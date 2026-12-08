# BMWeb

BMW diagnostics, coding and flashing in the browser. Nothing to install, no Windows.

**https://bmweb.danner.ink**

> In development. Anything that writes to the car is at your own risk.

## What it does

- Fault codes: read and clear, one module or the whole car
- Live values, data logging and activations
- Module coding
- Flashing, tuning and logging for the DME and gearbox
- Fault lookup, wiring diagrams and the parts catalogue
- A garage for your cars and their scan history

## What you need

- Desktop Chrome or Edge
- A K+DCAN USB cable
- Ignition on, engine off

An offline build comes with every [release](https://github.com/dader34/BMWeb/releases): unzip it and open `index.html`.

## Development

```sh
npm ci
python3 scripts/setup/fetch_repo_data.py   # generated data, not in the repo
npm run build
npm test
```

## License

GPLv3. Built on [EdiabasLib](https://github.com/uholeschak/ediabaslib) and
[MS45-Flasher](https://github.com/terraphantm/MS45-Flasher). See `LICENSE`
and `NOTICE.md`.
