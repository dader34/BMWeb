//! The `psdz` call refuses writes without starting the engine, reports the
//! engine's state, and relays a read to a real engine (ignored unless asked for).

use std::sync::{Arc, Mutex};
use std::time::Duration;

use bmweb_gateway::psdz::{locate, Engine, Setup};
use bmweb_gateway::{bind, serve, Options, Shared, Status};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

type Ws =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// A gateway with `engine`, and a tab connected to it past the hello.
async fn gateway(engine: Arc<Engine>, status: Shared) -> Ws {
    let opts = Options {
        listen: "127.0.0.1:0".parse().unwrap(),
        psdz: Some(engine),
        ..Options::default()
    };
    let listener = bind(&opts, &status).await.unwrap();
    let at = listener.local_addr().unwrap();
    tokio::spawn(serve(listener, opts, status));
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://{at}"))
        .await
        .unwrap();
    assert_eq!(next_json(&mut ws, 5).await["event"], "hello");
    ws
}

/// The next text frame as JSON, waiting at most `secs`.
async fn next_json(ws: &mut Ws, secs: u64) -> Value {
    loop {
        let m = tokio::time::timeout(Duration::from_secs(secs), ws.next())
            .await
            .expect("an answer in time")
            .unwrap()
            .unwrap();
        if let Message::Text(t) = m {
            return serde_json::from_str(t.as_str()).unwrap();
        }
    }
}

/// The answer to call `id`, skipping events.
async fn answer(ws: &mut Ws, id: u64, secs: u64) -> Value {
    loop {
        let v = next_json(ws, secs).await;
        if v["id"] == id {
            return v;
        }
    }
}

fn call(v: Value) -> Message {
    Message::Text(v.to_string().into())
}

#[tokio::test]
async fn writes_are_refused_before_the_engine_starts() {
    let status: Shared = Arc::new(Mutex::new(Status::default()));
    // a data folder with an empty manifest: nothing is fetched from the mirrors
    let data = std::env::temp_dir().join(format!("bmweb-psdz-test-data-{}", std::process::id()));
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(
        data.join(format!(
            "manifest-{}.json",
            bmweb_gateway::psdzdata::VERSION
        )),
        r#"{"files":{}}"#,
    )
    .unwrap();
    let setup = Setup {
        java: "/nonexistent/java".into(),
        jar: "/nonexistent/Psdz-Webservice.jar".into(),
        data: data.clone(),
        ediabas: std::env::temp_dir().join("bmweb-psdz-test-ediabas"),
        logs: std::env::temp_dir().join("bmweb-psdz-test-logs"),
    };
    let engine = Engine::new(Ok(setup), false, status.clone());
    let mut ws = gateway(engine.clone(), status).await;
    assert_eq!(
        next_json(&mut ws, 5).await,
        json!({ "event": "psdz", "state": "idle" })
    );

    for (id, method, path) in [
        (1, "POST", "/programming/executeasync/c1"),
        (2, "POST", "/vcm/writefa/c1"),
        (3, "GET", "/v3/api-docs"),
    ] {
        ws.send(call(
            json!({ "id": id, "op": "psdz", "method": method, "path": path, "body": {} }),
        ))
        .await
        .unwrap();
        let a = answer(&mut ws, id, 5).await;
        assert_eq!(a["ok"], false, "{path}");
        assert!(a["error"].as_str().unwrap().starts_with("refused"), "{a}");
    }
    let far = json!({ "url": "tcp://8.8.8.8:6801" });
    ws.send(call(json!({ "id": 4, "op": "psdz", "method": "POST",
        "path": "/connection/connectoverethernet", "body": far })))
        .await
        .unwrap();
    assert!(answer(&mut ws, 4, 5).await["error"]
        .as_str()
        .unwrap()
        .contains("not a car's address"));
    ws.send(call(json!({ "id": 5, "op": "psdzStatus" })))
        .await
        .unwrap();
    assert_eq!(answer(&mut ws, 5, 5).await["state"], "idle");

    // a read starts the engine; this one cannot, and says so
    ws.send(call(json!({ "id": 6, "op": "psdz", "method": "GET",
        "path": "/configuration/getpsdzversion" })))
        .await
        .unwrap();
    let a = answer(&mut ws, 6, 10).await;
    assert_eq!(a["ok"], false);
    assert_eq!(engine.state().name(), "failed");
    for dir in ["bmweb-psdz-test-ediabas", "bmweb-psdz-test-logs"] {
        let _ = std::fs::remove_dir_all(std::env::temp_dir().join(dir));
    }
    let _ = std::fs::remove_dir_all(data);
}

#[tokio::test]
async fn without_an_engine_the_call_says_so() {
    let status: Shared = Arc::new(Mutex::new(Status::default()));
    let engine = Engine::new(Err("not here".into()), false, status.clone());
    let mut ws = gateway(engine, status).await;
    assert_eq!(
        next_json(&mut ws, 5).await,
        json!({ "event": "psdz", "state": "notInstalled", "error": "not here" })
    );
    ws.send(call(json!({ "id": 1, "op": "psdz", "method": "GET",
        "path": "/configuration/getpsdzversion" })))
        .await
        .unwrap();
    assert_eq!(
        answer(&mut ws, 1, 5).await,
        json!({ "id": 1, "ok": false, "error": "not here" })
    );
}

/// Starts the real engine: run it with `cargo test --test psdz -- --ignored`.
#[tokio::test]
#[ignore = "needs a real engine: BMWEB_PSDZ_JAR, BMWEB_PSDZ_DATA and a Java runtime"]
async fn relays_a_read_to_the_real_engine() {
    assert!(
        std::env::var_os("BMWEB_PSDZ_JAR").is_some(),
        "set BMWEB_PSDZ_JAR (and BMWEB_PSDZ_DATA, BMWEB_PSDZ_JAVA) to run this"
    );
    let mut setup = locate().expect("the engine is set up");
    let home = std::env::temp_dir().join(format!("bmweb-psdz-it-{}", std::process::id()));
    setup.logs = home.join("logs");
    setup.ediabas = home.join("ediabas");
    let status: Shared = Arc::new(Mutex::new(Status::default()));
    let engine = Engine::new(Ok(setup), false, status.clone());
    let mut ws = gateway(engine.clone(), status).await;

    ws.send(call(json!({ "id": 1, "op": "psdz", "method": "GET",
        "path": "/configuration/getpsdzversion" })))
        .await
        .unwrap();
    let a = answer(&mut ws, 1, 300).await;
    engine.stop().await;
    let _ = std::fs::remove_dir_all(&home);
    assert_eq!(a["ok"], true, "{a}");
    assert_eq!(a["status"], 200);
    assert!(
        a["body"]["data"].as_str().is_some_and(|v| !v.is_empty()),
        "{a}"
    );
}
