# BMWeb gateway

Serves a car's Ethernet diagnostic port (ENET cable) to BMWeb in the
browser, which cannot open such connections itself. A small window shows
that it is running; closing it stops the gateway.

    cargo run --release                      # window, serves ws://127.0.0.1:6802
    cargo run --release -- --headless        # no window, events in the terminal
    cargo run --release -- --listen 0.0.0.0:6802   # serve the LAN as well

BMWeb uses it once opened with `?gateway=enet://127.0.0.1:6802` (kept for
later visits; `enet://127.0.0.1:6802/169.254.x.x` names the car instead of
taking the first one found). The Workshop then reaches the car through
"Ediabas default settings".

It gates nothing: anyone who can reach the port can talk to the car, so keep
the default address unless a LAN is meant. It connects only to private,
link-local and loopback addresses, and only to the car's ports (6801, 6811).

## Protocol

JSON text frames are calls (`{"id", "op", ...}`, answered with the same
`id`) and events; binary frames are the TCP stream to and from the car, as
it is.

| Call | Does |
|---|---|
| `{"op":"discover","ms":2000}` | Broadcasts the identification request on UDP 6811; answers `cars: [{address, data, vin, mac, diagAddress}]`. |
| `{"op":"connect","host":"169.254.x.x","port":6801}` | Opens the TCP connection to the car; the port defaults to 6801. |
| `{"op":"disconnect"}` | Closes it. |

Events: `hello` on connect, `closed` when the car ends the connection,
`writeFailed` when a binary frame cannot be sent.
