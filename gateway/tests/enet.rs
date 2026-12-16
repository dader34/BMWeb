//! The gateway finds a car on the network, relays its TCP stream both ways,
//! and refuses addresses and ports that are not a car's.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use bmweb_gateway::{bind, serve, Options, Status};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, UdpSocket};
use tokio_tungstenite::tungstenite::Message;

const VIN: &str = "WBA3A5C50DF123456";

/// A car on this machine: it answers the identification request and echoes
/// every diagnostic frame. Returns its UDP and TCP ports.
async fn fake_car() -> (u16, u16) {
    let udp = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let tcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let ports = (
        udp.local_addr().unwrap().port(),
        tcp.local_addr().unwrap().port(),
    );
    tokio::spawn(async move {
        let mut buf = [0u8; 64];
        while let Ok((_, from)) = udp.recv_from(&mut buf).await {
            let body = format!("DIAGADR10BMWMAC001A37B8A3FFBMWVIN{VIN}");
            let mut answer = vec![0, 0, 0, body.len() as u8, 0, 0x11];
            answer.extend_from_slice(body.as_bytes());
            udp.send_to(&answer, from).await.unwrap();
        }
    });
    tokio::spawn(async move {
        while let Ok((mut s, _)) = tcp.accept().await {
            tokio::spawn(async move {
                let mut buf = [0u8; 1024];
                while let Ok(n) = s.read(&mut buf).await {
                    if n == 0 || s.write_all(&buf[..n]).await.is_err() {
                        break;
                    }
                }
            });
        }
    });
    ports
}

/// The next text frame as JSON.
async fn next_json<S>(ws: &mut S) -> Value
where
    S: StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    loop {
        let m = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("an answer in time")
            .unwrap()
            .unwrap();
        if let Message::Text(t) = m {
            return serde_json::from_str(t.as_str()).unwrap();
        }
    }
}

#[tokio::test]
async fn finds_the_car_and_relays_its_stream() {
    let (control, diag) = fake_car().await;
    let status = Arc::new(Mutex::new(Status::default()));
    let opts = Options {
        listen: "127.0.0.1:0".parse().unwrap(),
        diag_port: diag,
        control_port: control,
        broadcasts: vec!["127.0.0.1".into()],
        ..Options::default()
    };
    let listener = bind(&opts, &status).await.unwrap();
    let at = listener.local_addr().unwrap();
    tokio::spawn(serve(listener, opts, status.clone()));

    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://{at}"))
        .await
        .unwrap();
    let hello = next_json(&mut ws).await;
    assert_eq!(
        hello,
        json!({ "event": "hello", "port": "enet", "gateway": "bmweb" })
    );

    let call = |v: Value| Message::Text(v.to_string().into());
    ws.send(call(json!({ "id": 1, "op": "discover", "ms": 300 })))
        .await
        .unwrap();
    let found = next_json(&mut ws).await;
    assert_eq!(found["id"], 1);
    assert_eq!(found["cars"][0]["address"], "127.0.0.1");
    assert_eq!(found["cars"][0]["vin"], VIN);

    ws.send(call(
        json!({ "id": 2, "op": "connect", "host": "127.0.0.1" }),
    ))
    .await
    .unwrap();
    assert_eq!(next_json(&mut ws).await, json!({ "id": 2, "ok": true }));
    assert_eq!(status.lock().unwrap().connections.len(), 1);

    // a diagnostic frame: length 2, control 1, tester F4 to unit 10, TesterPresent
    let frame = vec![0, 0, 0, 4, 0, 1, 0xf4, 0x10, 0x3e, 0x80];
    ws.send(Message::Binary(frame.clone().into()))
        .await
        .unwrap();
    let mut back = Vec::new();
    while back.len() < frame.len() {
        if let Message::Binary(b) = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
        {
            back.extend_from_slice(&b);
        }
    }
    assert_eq!(back, frame);

    ws.send(call(json!({ "id": 3, "op": "connect", "host": "8.8.8.8" })))
        .await
        .unwrap();
    let refused = next_json(&mut ws).await;
    assert_eq!(refused["ok"], false);
    assert!(refused["error"]
        .as_str()
        .unwrap()
        .contains("not a car's address"));

    ws.send(call(
        json!({ "id": 4, "op": "connect", "host": "127.0.0.1", "port": 22 }),
    ))
    .await
    .unwrap();
    let refused = next_json(&mut ws).await;
    assert!(refused["error"]
        .as_str()
        .unwrap()
        .contains("not one of the car's"));

    ws.send(call(json!({ "id": 5, "op": "disconnect" })))
        .await
        .unwrap();
    assert_eq!(next_json(&mut ws).await, json!({ "id": 5, "ok": true }));
    assert!(status.lock().unwrap().connections.is_empty());
}
