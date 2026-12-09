<p align="center">
  <img src="app/renderer/logo.svg" width="88" alt="BMWeb logo">
</p>

<h1 align="center">BMWeb</h1>

<p align="center">
  BMW diagnostics, coding and flashing in your browser.<br>
  Nothing to install. No Windows.
</p>

<p align="center">
  <a href="https://bmweb.danner.ink"><b>Open BMWeb</b></a> ·
  <a href="https://github.com/dader34/BMWeb/releases">Offline download</a>
</p>

![BMWeb home](.github/screenshots/apps.png)

> [!WARNING]
> BMWeb is still in development. Anything that writes to the car is at your own risk.

## What it does

| | |
|---|---|
| **Fault codes** | Read and clear, one module or the whole car |
| **Live data** | Live values, data logging and activations |
| **Coding** | Change your car's configuration |
| **Flashing** | Flash, tune and log the DME and gearbox |
| **Reference** | Fault lookup, wiring diagrams and the parts catalogue |
| **Garage** | Keep your cars and their scan history |

## Getting started

1. Use desktop **Chrome** or **Edge**.
2. Plug a **K+DCAN USB cable** into the computer and the car.
3. Turn the ignition on, engine off.
4. Open [bmweb.danner.ink](https://bmweb.danner.ink) and pick your car.

No internet at the car? Get the offline build from the
[releases](https://github.com/dader34/BMWeb/releases), unzip it and open `index.html`.
BMWeb Scanner, Tool32 and WebKFP also come as their own smaller zips.

## Screenshots

**Every module, grouped by system**

![E46 control modules](.github/screenshots/modules.png)

**Fault code lookup**

![Fault code search](.github/screenshots/fault-codes.png)

**Wiring diagrams**

![Fuel pump wiring diagram](.github/screenshots/wiring.png)

**Whole-car scanner**

![BMWeb Scanner](.github/screenshots/scanner.png)

## Development

```sh
npm ci
python3 scripts/setup/fetch_repo_data.py   # generated data, not in the repo
npm run build
npm test
```

## License

GPLv3. Built on [EdiabasLib](https://github.com/uholeschak/ediabaslib) and
[MS45-Flasher](https://github.com/terraphantm/MS45-Flasher).
See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
