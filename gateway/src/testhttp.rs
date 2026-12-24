//! A small HTTP server for the tests: each request gets the answer a closure
//! gives for it. It stands in for a mirror or for the engine.

use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// One request, as far as the tests look at it.
pub struct Request {
    #[cfg_attr(not(unix), allow(dead_code))]
    pub method: String,
    /// path and query
    pub path: String,
    /// the Range header, if sent
    pub range: Option<String>,
}

/// One answer.
pub struct Answer {
    pub status: u16,
    pub body: Vec<u8>,
    /// how long to wait before answering
    pub wait: Duration,
    /// send the body in pieces of this size, pausing this long between them
    pub pace: Option<(usize, Duration)>,
    /// send only this much of the body, then keep the connection open in silence
    pub stall_after: Option<usize>,
}

impl Answer {
    pub fn new(status: u16, body: impl Into<Vec<u8>>) -> Answer {
        Answer {
            status,
            body: body.into(),
            wait: Duration::ZERO,
            pace: None,
            stall_after: None,
        }
    }
}

/// Starts a server on a free loopback port; gives its base URL, ending in `/`.
pub async fn serve(answer: impl Fn(&Request) -> Answer + Send + Sync + 'static) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = listener.local_addr().unwrap();
    let answer = Arc::new(answer);
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let answer = answer.clone();
            tokio::spawn(async move {
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if stream.read_exact(&mut byte).await.is_err() {
                        return;
                    }
                    head.push(byte[0]);
                }
                let head = String::from_utf8_lossy(&head).into_owned();
                let mut lines = head.lines();
                let mut first = lines.next().unwrap_or("").split(' ');
                let (method, path) = (first.next().unwrap_or(""), first.next().unwrap_or(""));
                let header = |name: &str| {
                    head.lines()
                        .filter_map(|l| l.split_once(": "))
                        .find(|(k, _)| k.eq_ignore_ascii_case(name))
                        .map(|(_, v)| v.to_string())
                };
                let sent = header("content-length").and_then(|n| n.parse().ok());
                let mut body = vec![0u8; sent.unwrap_or(0)];
                if stream.read_exact(&mut body).await.is_err() {
                    return;
                }
                let a = answer(&Request {
                    method: method.to_string(),
                    path: path.to_string(),
                    range: header("range"),
                });
                tokio::time::sleep(a.wait).await;
                let head = format!(
                    "HTTP/1.1 {} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    a.status,
                    a.body.len()
                );
                let _ = stream.write_all(head.as_bytes()).await;
                let send = &a.body[..a.stall_after.unwrap_or(a.body.len()).min(a.body.len())];
                let (piece, pause) = a.pace.unwrap_or((send.len().max(1), Duration::ZERO));
                for part in send.chunks(piece) {
                    if stream.write_all(part).await.is_err() {
                        return;
                    }
                    let _ = stream.flush().await;
                    tokio::time::sleep(pause).await;
                }
                if a.stall_after.is_some() {
                    std::future::pending::<()>().await;
                }
                let _ = stream.shutdown().await;
            });
        }
    });
    format!("http://{at}/")
}
