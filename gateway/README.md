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
| `{"op":"discover","ms":2000}` | Broadcasts the identification request on UDP 6811, on every network connection; answers `cars: [{address, data, vin, mac, diagAddress}]`. |
| `{"op":"connect","host":"169.254.x.x","port":6801}` | Opens the TCP connection to the car, through the network connection it answered on; the port defaults to 6801. |
| `{"op":"disconnect"}` | Closes it. |
| `{"op":"psdz","method":"GET","path":"/vcm/requestfa/ID","body":{...}}` | Calls the programming engine; answers `{ok, status, body}`. |
| `{"op":"psdzStatus"}` | The engine's state. |
| `{"op":"psdzStart"}` | Starts the engine ahead of the first call. |

Events: `hello` on connect, `closed` when the car ends the connection,
`writeFailed` when a binary frame cannot be sent, `psdz` with the engine's
`state` (`notInstalled`, `idle`, `starting`, `ready`, `failed`, with an
`error`) on connect and whenever it changes.

## Programming engine

The gateway also hosts BMW's PSdZ web service (Java). It starts it on a
free loopback port on the first `psdz` call (about 40 s), stops it when the
gateway quits or is told to end, and starts it again on the next call if it
stopped. BMWeb reaches it only through the `psdz` call, never directly.

On macOS the engine is started with `macos/keep-on-cable.c` loaded, which keeps
its connections to a link-local car on the cable when WiFi is on as well. Only
the app has it, not a plain `cargo run`.

The engine reads a series' planning data only at its start, so the gateway
restarts it when a call first names a series. It never does while a write
call or a plan execution is under way: the call that needs the restart is
refused until that has ended.

One gateway runs per folder (`BMWEB_GATEWAY_HOME`); a second one closes at once.

Only read and plan calls pass (`READS` in `src/psdz.rs`): reads of the car,
connect/close, and the generate/filter/build calculations. Calls that
execute, write, reset, unlock or handle tokens (`WRITES`) pass only on a
connection this gateway made to a car, the real one or the simulator, and
not at all with `BMWEB_PSDZ_ALLOW_WRITES=0`; anything else is always
refused. Connect calls may only name a car's private or link-local address.

It looks for `psdz/` beside the program, in the macOS app's
`Contents/Resources/psdz`, then in the gateway's own folder
(`BMWEB_GATEWAY_HOME`): `runtime/` (Java), `webservice/` (the jar and
`prodias/`) and `data/` (the folder holding `psdzdata/`).

### First-time setup

When none is found (and no `BMWEB_PSDZ_*` variable names one), the window
shows only the first-time setup until it has run; `--headless` runs it
before serving and stops if it fails. In the window nothing is fetched
before the user presses Download. It downloads about 160 MB into the gateway's own
folder and unpacks it in the program itself, with no shell or system tools:

- a Java runtime: Eclipse Temurin 21 for the platform, from Adoptium's
  release files, checked against the SHA-256 in `src/setup.rs`;
- the web service: `psdz/engine/VERSION.json` and `.pack` on the mirrors,
  the manifest checked against `ENGINE_MANIFEST_SHA256`, each file against
  the manifest;
- the data the engine starts from (`mainseries`, `mapping`, `security`,
  `extLibs`), by the data manifest, itself checked against
  `MANIFEST_SHA256` in `src/psdzdata.rs` (set it with `VERSION` there). A
  series' planning data (`kiswb`) is fetched when a call first names the series.

The folder counts as installed once every step has succeeded: the setup
then writes `psdz/setup-complete`. Without that file the setup is offered
again and fetches only what is missing.

A download has no time limit, only one on standing still (60 s). A mirror's
answer is taken only if it is the range asked for and matches its checksum;
otherwise the next mirror is asked.

`scripts/pack-engine.py WEBSERVICE_DIR OUT_DIR` makes the web service's pack
and manifest for the mirrors and prints the version and checksum to set in
`src/setup.rs`.

For development:

| Variable | Is |
|---|---|
| `BMWEB_PSDZ_JAR` | the `Psdz-Webservice-*.jar`, or its folder |
| `BMWEB_PSDZ_JAVA` | `java`, or a JDK/runtime folder (17 or newer); else the bundle's, else `JAVA_HOME` |
| `BMWEB_PSDZ_DATA` | the folder holding `psdzdata/` |
| `BMWEB_PSDZ_BUNDLE` | a `psdz/` folder laid out as above |
| `BMWEB_GATEWAY_HOME` | where logs (`logs/`), the engine's work folders and a first-time setup go |
| `BMWEB_PSDZ_MIRROR` | a mirror to try before the built-in ones, e.g. `http://127.0.0.1:8000/`; it must answer range requests |

    BMWEB_PSDZ_JAR=.../WebService BMWEB_PSDZ_JAVA=/path/to/jdk \
    BMWEB_PSDZ_DATA=/path/to/psdz cargo run -- --headless

`scripts/bundle-psdz.sh WEBSERVICE_DIR JDK_HOME [OUT] [--data DATA_ROOT]`
lays out `psdz/` with a jlink-trimmed runtime, in `build/psdz` by default.
That folder is git-ignored: BMW's files never go into the repo.

The test against a real engine is ignored unless asked for, with
`BMWEB_PSDZ_JAR` (and `BMWEB_PSDZ_DATA`, a Java) set:
`cargo test --test psdz -- --ignored`. The tests of the simulator and of the
release check's write verdict: `node --test gateway/tests/*.test.mjs`.

## Updates

The gateway reads a signed manifest at
`https://bmweb.danner.ink/gateway/latest.json` (from `app/site/gateway/latest.json`)
at start and then at most once a day (`"autoUpdate": false` in its
`settings.json` turns that off; Settings > Updates checks by hand). It
installs a release only if the manifest is signed with the owner's Ed25519
key, names a newer version, and the file matches the manifest's size and
SHA-256. It waits while a tab is connected or programming is busy.

- Windows and Linux: the new program replaces the old one by rename beside
  it; "Restart now" stops the engine and starts it.
- macOS: the app is replaced the same way where it can be written (the
  Applications folder). An app run from where it was unzipped sits in a
  read-only copy; there the checked file goes to Downloads and "Show file"
  reveals it for the user to install.

The owner's public key is `PUBLIC_KEY_HEX` in `src/update.rs`; with it
empty the gateway says "No update key built in" and fetches nothing. The
key file stays out of the repo. A new pair is made with:

    cargo run --example release -- keygen ~/keys/bmweb-gateway-release.key

That prints the public key for `PUBLIC_KEY_HEX`. For each release, from the
release's checkout (the version must match `Cargo.toml`), one
`PLATFORM=FILE=URL` per build; PLATFORM is the OS and architecture, e.g.
`macos-aarch64`, `macos-x86_64`, `windows-x86_64`, `linux-x86_64`:

    cargo run --example release -- sign ~/keys/bmweb-gateway-release.key 0.1.1 \
      ../app/site/gateway/latest.json \
      windows-x86_64=dist/bmweb-gateway.exe=https://.../bmweb-gateway.exe \
      linux-x86_64=dist/bmweb-gateway=https://.../bmweb-gateway \
      macos-aarch64=dist/BMWeb-gateway.zip=https://.../BMWeb-gateway.zip

The Windows and Linux files are the program itself; the macOS file is what
the user installs: `scripts/bundle-macos.sh` makes the app for Apple silicon
and Intel in one and zips it into `dist/`, so both macOS platforms name the
same file. Downloads must be HTTPS
and at most 256 MB.
