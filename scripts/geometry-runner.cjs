// Electron runner for the geometry tests (src/tests/geometry): loads the geometry page in a hidden window, calls each
// window.__geometry function given on the command line and prints the results as one JSON line. Real Chromium layout,
// so container queries, fonts and wrapping are measured as the app renders them.
//
//   electron scripts/geometry-runner.cjs <url> '<[{"fn":"mtplx","args":[300]}]>'
const { app, BrowserWindow } = require('electron')

const [url, callsJson] = process.argv.slice(-2)
app.dock?.hide()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1500, height: 1000, webPreferences: { backgroundThrottling: false } })
  await win.loadURL(url)
  const calls = JSON.parse(callsJson)
  const out = await win.webContents.executeJavaScript(`(async () => {
    await window.__geometryReady
    const out = []
    for (const c of ${JSON.stringify(calls)}) out.push(await window.__geometry[c.fn](...c.args))
    return out
  })()`)
  process.stdout.write(`GEOMETRY_RESULT ${JSON.stringify(out)}\n`)
  app.exit(0)
}).catch((err) => { process.stderr.write(`${err && err.stack || err}\n`); app.exit(1) })
