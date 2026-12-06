# OBD Livre — architecture and module contracts

**What it is.** A free, ad-free, offline-capable web app (PWA) for cheap ELM327 OBD-II adapters.
It runs in Chrome on Android (Bluetooth Classic SPP through the Web Serial API, Chrome 138+),
in Chrome/Edge on desktop (COM ports through Web Serial), with Web Bluetooth for BLE adapters and a
built-in simulator. Features: adapter/car diagnostic wizard, live dashboard, fast multi-PID polling,
session recording (IndexedDB) with charts and CSV/JSON export, DTC read/clear with pt-BR descriptions,
readiness monitors, freeze frame, vehicle info (VIN, calibration IDs, ECU name), fuel consumption for
Brazilian fuels (E30 gasoline, hydrated ethanol, flex mixes), and a raw terminal.

**Reference vehicle (the user's real car — this path must be flawless):** ISO 15765-4 CAN, 11-bit IDs,
500 kbaud (ELM protocol `6`), engine ECU answers at `7E8`, Android phone, generic blue ELM327
Bluetooth Classic clone. Other protocols must be handled sensibly.

---

## 1. Ground rules (every module)

1. Plain JavaScript ES modules. No dependencies, no bundler, no TypeScript, no build step.
   `package.json` has `"type": "module"`; tests run with `npm test` (= `node --test tests/*.test.js`).
2. Everything under `js/` **except** `js/transport/serial.js`, `js/transport/ble.js`, `js/data/store.js`,
   `js/pwa.js` and `js/ui/**` must import and run in Node 24 (no DOM / `navigator` / `window` use at import
   time or inside pure functions). Browser-only modules must still *import* cleanly in Node when possible
   (guard `navigator` access inside functions).
3. Relative imports with explicit `.js` extension (e.g. `import { PIDS } from '../obd/pids.js'`).
4. Bytes are `number[]` (0..255). Hex strings are uppercase.
5. User-facing text (names, units, error messages, descriptions) in **Brazilian Portuguese**.
   Identifiers and code comments in English.
6. Tests: `node:test` + `node:assert/strict`, in `tests/<area>.test.js`. No browser, no network in tests.
7. **Only edit the files you own** (section 2). If a contract here is impossible or wrong, implement the
   closest sensible thing and report the deviation in your final summary.
8. No runtime network access besides the OBD adapter. No analytics, ads, CDNs or remote fonts.
9. Be defensive: cheap clones send garbage, NUL bytes, partial lines, lowercase hex, stray spaces,
   `\r\n` instead of `\r`. Never crash on malformed input; return an error object instead.
10. Never hardcode real personal data (real VINs, names). The simulator uses the fake VIN `9ZZTESTE0XX000001`.

## 2. File ownership

| Owner | Files |
|---|---|
| A1 — OBD data | `js/obd/pids.js`, `js/obd/dtc.js`, `tests/pids.test.js`, `tests/dtc.test.js` |
| A2 — DTC dictionary | `js/obd/dtc-db.js`, `tests/dtc-db.test.js` |
| B — ELM327 + OBD service | `js/elm/parse.js`, `js/elm/elm327.js`, `js/elm/identify.js`, `js/obd/obd.js`, `tests/parse.test.js`, `tests/elm327.test.js`, `tests/obd.test.js` |
| C — Simulator | `js/sim/simulator.js`, `js/transport/sim.js`, `tests/simulator.test.js` |
| D — Device transports | `js/transport/serial.js`, `js/transport/ble.js`, `js/transport/util.js`, `tests/transport.test.js` |
| E — Data and fuel | `js/obd/fuel.js`, `js/data/store.js`, `js/data/export.js`, `js/data/stats.js`, `js/data/settings.js`, `tests/fuel.test.js`, `tests/export.test.js`, `tests/stats.test.js`, `tests/settings.test.js` |
| F — Chart | `js/ui/chart.js`, `js/ui/chart-math.js`, `tests/chart-math.test.js` |
| G — PWA shell | `manifest.webmanifest`, `sw.js`, `js/pwa.js`, `icons/*`, `tools/serve.mjs`, `tools/make-icons.mjs`, `iniciar.bat`, `.nojekyll` |
| Lead | `index.html`, `css/app.css`, `js/main.js`, `js/ui/*` (except chart files), `README.md`, `package.json`, `docs/*` |

---

## 3. ELM327 wire format (shared truth for B and C)

The simulator (C) must emit exactly these canonical formats; the parser/driver (B) must accept them **and**
the variations listed (spaces or not, `\r` or `\r\n`, trailing spaces, NUL bytes, lowercase).

### 3.1 Framing
- Commands are ASCII terminated by `\r`. The ELM ignores spaces and case. A bare `\r` **repeats the last
  command** on a real ELM — the driver must never send a bare `\r`.
- Every response ends with the prompt `>`. Canonical layout with `ATE0 ATL0`:
  `<line1>\r<line2>\r\r>` (each line ends with `\r`, then one extra `\r`, then `>`).
  With `ATL1`, line ends are `\r\n`. With `ATE1` (the default after `ATZ`), the echoed command and `\r` come first.
- With `ATS1` (default) every data byte is followed by a space: `41 0C 1A F8 \r`. With `ATS0`: `410C1AF8\r`.
- `ATZ` → about 0.5–1 s pause, then `\r\rELM327 v1.5\r\r>`. After `ATZ` the defaults are: `E1 L0 S1 H0 AT1 CAF1`;
  the protocol chosen with `ATSP` persists across `ATZ`.
- Setting commands answer `OK\r\r>`. Unknown/unsupported commands answer `?\r\r>`.
- `ATI` → `ELM327 v1.5`; `AT@1` → `OBDII to RS232 Interpreter`; `ATRV` → `12.6V` (or `14.2V` engine running);
  `ATDP` → `AUTO, ISO 15765-4 (CAN 11/500)`; `ATDPN` → `A6` (`A` prefix = chosen automatically) or `6`.
  `ATIGN` → `ON`/`OFF`.

### 3.2 Protocols (ELM numbering, single uppercase hex char)
`0` auto, `1` SAE J1850 PWM, `2` SAE J1850 VPW, `3` ISO 9141-2, `4` ISO 14230-4 KWP (5 baud init),
`5` ISO 14230-4 KWP (fast init), `6` ISO 15765-4 CAN 11 bit 500k, `7` CAN 29 bit 500k, `8` CAN 11 bit 250k,
`9` CAN 29 bit 250k, `A` SAE J1939, `B` USER1 CAN, `C` USER2 CAN. CAN = `6`..`C`.

### 3.3 Search and errors
- First OBD request with `ATSP0`: `SEARCHING...\r<data lines>\r\r>`; on failure `SEARCHING...\rUNABLE TO CONNECT\r\r>`.
- K-line first request may print `BUS INIT: ...OK\r<data>` or `BUS INIT: ...ERROR`.
- Error strings (whole line unless noted): `NO DATA`, `UNABLE TO CONNECT`, `BUS INIT: ...ERROR`,
  `BUS ERROR`, `CAN ERROR`, `DATA ERROR`, `<DATA ERROR` (suffix on a data line), `<RX ERROR` (suffix),
  `BUFFER FULL`, `STOPPED`, `FB ERROR`, `LV RESET`, `ACT ALERT`, `ERRxx` (e.g. `ERR94`), `?`.

### 3.4 Data line formats (examples use RPM request `010C` → payload `41 0C 1A F8`)
| Mode | Canonical output line(s) |
|---|---|
| CAN 11-bit, `H0`, `S1` | `41 0C 1A F8 ` |
| CAN 11-bit, `H0`, `S0` | `410C1AF8` |
| CAN 11-bit, `H1`, `S1` | `7E8 04 41 0C 1A F8 AA AA AA ` — 3-hex-char header, then **PCI byte** (`04` = single frame, 4 data bytes), then data, then padding up to 8 bytes (padding value varies by ECU: `00`, `55`, `AA`, `CC`). Use the PCI length; ignore padding. |
| CAN 11-bit, `H1`, `S0` | `7E804410C1AF8AAAAAA` |
| CAN 29-bit, `H1`, `S1` | `18 DA F1 10 04 41 0C 1A F8 00 00 00 ` — 4-byte header (ECU = header string `18DAF110`). |
| Non-CAN, `H1` | `48 6B 10 41 0C 1A F8 D3 ` — 3 header bytes (ECU id = 3rd byte `10`), data, **checksum** (last byte, sum of previous bytes mod 256). |
| Non-CAN, `H0` | `41 0C 1A F8 ` |

**Multi-frame (ISO-TP, CAN only).** Example: VIN `0902` → payload `49 02 01` + 17 ASCII bytes = 20 (0x014) bytes.
- `H1`: raw frames with PCI — first frame `10 14` (high nibble 1, 12-bit length 0x014), then consecutive frames `21`, `22`, … (seq wraps `2F`→`20`), 7 data bytes each, truncated to the length:
  ```
  7E8 10 14 49 02 01 39 5A 5A
  7E8 21 54 45 53 54 45 30 58
  7E8 22 58 30 30 30 30 30 31
  ```
- `H0` (ELM reassembly formatting): a length line of 3 hex chars, then `N:` lines (`N` = 0..F, wraps):
  ```
  014
  0: 49 02 01 39 5A 5A
  1: 54 45 53 54 45 30 58
  2: 58 30 30 30 30 30 31
  ```
  With `S0` the same lines have no spaces: `014`, `0:490201395A5A`, `1:54455354453058`, `2:58303030303031`.
- Several ECUs can answer the same request (e.g. `7E8` engine and `7E9` transmission). With `H1` each frame carries its header, so frames are grouped per header before reassembly. With `H0` they cannot be told apart.

### 3.5 Request shortcuts the driver uses
- **Multi-PID (CAN only, mode 01):** up to 6 PIDs in one request: `010C0D11` → payload
  `41 0C 1A F8 0D 32 11 40` (8 bytes → arrives multi-frame). Unsupported PIDs are simply omitted by the ECU.
  If none is supported → `NO DATA`. On non-CAN protocols multi-PID is not allowed (simulator answers `NO DATA`).
- **Response count digit:** a single extra hex digit at the end of an OBD request (odd number of hex
  digits) tells the ELM how many responses to wait for, so it returns immediately: `010C1`, `010C0D111`, `031`.
  The ELM strips it before sending. Only safe with **physical addressing** of one ECU (see `ATSH`).
- **Physical addressing on CAN 11-bit:** `ATSH 7E0` sends requests to the engine ECU only (response
  `7E8`); `ATSH 7DF` restores functional (broadcast) addressing. Request ID = response ID − 8.

### 3.6 Payloads per mode (bytes after headers/PCI, starting at the response mode byte)
- Mode 01 PID `pp`: `41 pp <data>`; supported-PID bitmaps `0100`, `0120`, `0140`, … return 4 bytes; bit 7 of byte A is PID `base+1`, bit 0 of byte D is PID `base+0x20` (= next bitmap supported).
- Mode 02 (freeze frame) request `02 pp ff` (ff = frame, use `00`): `42 pp ff <data>`; `02 02 00` → `42 02 00 b1 b2` (DTC that stored the frame).
- Mode 03 / 07 / 0A (stored / pending / permanent DTCs): response mode `43` / `47` / `4A`.
  - **CAN:** `43 NN b1 b2 b1 b2 …` (NN = count). `43 00` = none.
  - **Non-CAN:** no count byte; each message has 3 slots: `43 01 33 04 20 00 00`; `00 00` = empty slot; several messages if more than 3 codes.
- Mode 04 (clear): `44`.
- Mode 09: `09 00` bitmap → `49 00 <4 bytes>`; `09 02` VIN → CAN `49 02 01 <17 ASCII>`; non-CAN: 5 messages `49 02 01 00 00 00 39`, `49 02 02 5A 5A 54 45` … (message counter then 4 bytes each; leading zero padding); `09 04` calibration IDs (16 ASCII bytes each, zero padded; CAN has a count byte after `49 04`), `09 06` CVNs (4 bytes each), `09 0A` ECU name (20 ASCII bytes, e.g. `ECM` + `0x00` + `-EngineControl`, zero padded).
- DTC bytes → text: bits 7-6 of b1: `00` P, `01` C, `10` B, `11` U; bits 5-4 = first digit (0–3); bits 3-0 = second digit (hex); b2 = last two hex digits. `01 33` → `P0133`; `C1 23` → `U0123`.

---

## 4. Contracts

### 4.1 Transport (implemented by D for serial/BLE and by C for the simulator)
```js
/** @typedef {Object} Transport
 * @property {'serial'|'ble'|'sim'} kind
 * @property {string} label                    // e.g. "OBDII (Bluetooth)", "COM5", "Simulador"
 * @property {() => Promise<void>} open         // rejects with Error whose message is pt-BR
 * @property {(text: string) => Promise<void>} write   // writes text as-is (the driver appends '\r')
 * @property {() => Promise<void>} close        // idempotent; afterwards onClose handler fires once
 * @property {(fn: (chunk: string) => void) => void} onData    // single receiver; replaces previous
 * @property {(fn: (err?: Error) => void) => void} onClose     // fires once when the link drops or is closed
 * @property {boolean} isOpen
 */
```
**`js/transport/serial.js` (D, browser only)**
```js
export const SPP_UUID = '00001101-0000-1000-8000-00805f9b34fb';
export function isSerialSupported(): boolean
export async function requestSerialTransport({ mode = 'bluetooth' /* 'bluetooth' | 'any' */, baudRate = 38400 } = {}): Promise<Transport>
  // 'bluetooth': navigator.serial.requestPort with allowedBluetoothServiceClassIds [SPP_UUID] and a
  //   bluetoothServiceClassId filter (Android Chrome 138+ lists paired Bluetooth Classic devices;
  //   desktop Chrome 117+ lists paired RFCOMM devices). 'any': no filter (desktop COM/USB ports).
  //   Must verify the exact options against current Chrome docs and handle older Chrome gracefully.
export async function getGrantedSerialTransports({ baudRate } = {}): Promise<Transport[]>   // navigator.serial.getPorts()
export function describeSerialSupport(): { supported: boolean, reason: string /* pt-BR */ }
```
Read loop with `port.readable.getReader()` + `TextDecoder`; recoverable read errors (break/framing/parity/
overrun) re-acquire the reader; fatal errors or `done` → `onClose(err)`. Android does not fire serial
`disconnect` events for Bluetooth: rely on read errors. `close()` cancels the reader, releases locks, closes
the port, never throws.

**`js/transport/ble.js` (D, browser only)**
```js
export function isBleSupported(): boolean
export async function requestBleTransport(): Promise<Transport>
  // navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: KNOWN_SERVICES })
  // then auto-discover: in each known service find a notify/indicate characteristic (RX) and a
  // write/writeWithoutResponse characteristic (TX). Known profiles: 0000fff0 (fff1 notify / fff2 write),
  // 0000ffe0 (ffe1 both), 000018f0 (2af0 notify / 2af1 write), Nordic UART 6e400001-b5a3-f393-e0a9-e50e24dcca9e,
  // Microchip transparent UART 49535343-fe7d-4ae5-8fa9-9fafd205e455, e7810a71-73ae-499d-8c15-faa9aef0c3f2.
  // Writes split into <= 20-byte chunks, prefer writeWithoutResponse. gattserverdisconnected → onClose.
export const KNOWN_SERVICES: string[]
```
**`js/transport/util.js` (D, pure)** — helpers shared by transports, e.g. `chunkString(str, size)`,
`friendlySerialError(err): string` (pt-BR message for NotFoundError, SecurityError, NetworkError, InvalidStateError…).

**`js/transport/sim.js` (C)**
```js
export function createSimTransport(simOptions = {}): Transport & { sim: CarSimulator }
  // kind 'sim', label 'Simulador'. write() buffers until '\r', then sim.handle(cmd) and emits the
  // response through the onData receiver after delayMs, split into 1–3 chunks (like Bluetooth does).
```

### 4.2 `js/elm/parse.js` (B, pure)
```js
export const PROTOCOL_NAMES: Record<string,string>     // '0'..'C' → pt-BR names (see 3.2)
export function isCanProtocol(p: string): boolean
export function splitLines(raw: string): string[]      // strips NUL/'>', splits on \r/\n, trims, drops empty
export function detectError(lines: string[]): null | { code: string, message: string }
  // codes: NO_DATA, UNABLE_TO_CONNECT, BUS_INIT_ERROR, BUS_ERROR, CAN_ERROR, DATA_ERROR, RX_ERROR,
  // BUFFER_FULL, STOPPED, FB_ERROR, LV_RESET, ACT_ALERT, ELM_ERROR (ERRxx), UNKNOWN_COMMAND ('?')
  // Returns an error only if there is no usable hex data line. message = pt-BR explanation.
export function parseResponse(lines: string[], { protocol: string, headers: boolean }): Message[]
  // Message = { ecu: string|null, bytes: number[] }  — bytes start at the response mode byte (0x41…).
  // CAN+H1: group by header, ISO-TP reassembly via PCI (SF/FF/CF), strip padding. CAN 29-bit headers too.
  // CAN+H0: handles the "014 / 0: / 1:" formatting and plain single-frame lines (ecu null).
  // Non-CAN+H1: strip 3 header bytes + checksum, ecu = 3rd header byte. Non-CAN+H0: whole line.
  // Ignores non-hex lines (SEARCHING..., BUS INIT: ...OK, OK) and '<DATA ERROR' suffixes.
export function parseDtcPayload(bytes: number[], { can: boolean }): string[]   // ['P0133', …], skips 0000
export function decodeDtc(b1: number, b2: number): string
export function parseVersion(idString: string): string | null   // 'ELM327 v2.1' → '2.1'
```

### 4.3 `js/elm/elm327.js` (B, pure — works with any Transport)
```js
export class ELM327 {
  constructor(transport, { onLog?: (dir: 'tx'|'rx'|'info'|'error', text: string) => void, now?: () => number } = {})
  async open(): Promise<void>                    // transport.open() + wiring
  async close(): Promise<void>
  get isOpen(): boolean
  async send(cmd: string, { timeoutMs = 2500 } = {}): Promise<SendResult>
    // SendResult = { ok: boolean, lines: string[], raw: string, error: null | {code, message}, ms: number }
    // Serialized through an internal queue. Writes cmd + '\r', collects until '>', removes the echo line,
    // splits lines, runs detectError. Timeout → { ok:false, error:{code:'TIMEOUT', message} }.
    // After a timeout, the next send first waits up to ~1 s for a stray '>' and discards it.
    // Throws only if the transport is closed (error code DISCONNECTED).
  async init({ protocol = '0', headers = true, onStep } = {}): Promise<InitResult>
    // ATZ (5 s; retry once, then ATWS), ATE0, ATL0, ATS0 (keep going if '?'), ATH1 (or H0 if headers:false),
    // ATAT1, ATSP{protocol}, then 0100 with a 25 s timeout (search), ATDPN, ATDP, ATRV.
    // Picks the engine ECU (7E8 on CAN 11-bit, 18DAF110 on 29-bit, '10' on non-CAN, else first responder).
    // On CAN 11-bit with an engine ECU found: tests physical addressing + response-count digit (ATSH 7E0,
    // then 01001); keeps them enabled only if they work. onStep(stepKey, info) reports progress for the UI;
    // the 'optimize' step's info has { requested, optimizations, capabilities } and a pt-BR message that
    // names what the user turned off.
    // InitResult = { adapterId: 'ELM327 v1.5', version: '1.5', voltage: number|null,
    //   protocol: { code: '6', name: string, auto: boolean } | null, ecus: string[], engineEcu: string|null,
    //   supported01: number[] /* from the 0100 bitmap of all ECUs */, connected: boolean,
    //   error: null | {code, message},
    //   capabilities: { multiPid, responseCount, physical }   /* verified by this init, whatever was requested */,
    //   optimizations: { multiPid, responseCount, physical }  /* requested AND verified */ }
    // Each init re-tests everything, so an optimization lowered at run time comes back on re-init.
  get protocol(): string|null      // '6'
  get isCan(): boolean
  get headers(): boolean
  async readVoltage(): Promise<number|null>          // ATRV
  async request(hex: string, { scope = 'engine' /* 'engine' | 'all' */, timeoutMs, expectMode } = {}):
    Promise<{ messages: Message[], negatives: { ecu: string|null, nrc: number }[], error: null|{code,message}, ms: number }>
    // scope 'all' temporarily uses functional addressing (ATSH 7DF on CAN 11-bit) and no response-count
    // digit; scope 'engine' uses the physical/response-count optimizations when enabled.
    // Filters messages whose first byte != expectMode (default: request mode + 0x40).
    // negatives: final `7F <mode> <nrc>` refusals of ECUs that did not answer positively, also next to
    // positive replies (NRC 0x78 "response pending" is never listed). error stays null when any positive
    // reply exists, and is NEGATIVE_RESPONSE when only refusals arrived.
  setOptimizations({ multiPid, responseCount, physical }): void
    // The user's settings: call BEFORE init(); kept across init(). Never AND InitResult.optimizations back in.
  get optimizations()              // requested AND verified by the last init (all false before init)
  get capabilities()               // verified by the last init; lowered at run time if ATSH or the count digit stops working
}
```

### 4.4 `js/elm/identify.js` (B)
```js
export async function identifyAdapter(elm, { onStep } = {}): Promise<AdapterReport>
  // AdapterReport = { idString, claimedVersion, description /* AT@1 */, stn: string|null /* STI */,
  //   tests: [{ cmd, introducedIn, supported, response }], estimatedVersion: string|null,
  //   verdict: 'ok' | 'clone-ok' | 'clone-limited' | 'unknown', summary: string /* pt-BR */ }
```
Only harmless read-only commands. **Never** send commands that change baud rate, enter low-power mode or
write EEPROM (`BRD`, `BRT`, `LP`, `PP xx`, `SD`, `@3`, `CV`, `MA`/`MR`/`MT` monitors…). Verify in which
firmware version each tested command appeared (ELM327 datasheet) before relying on it; mark the result as
indicative. A fake "v2.1" that fails v1.4+/v2.0 commands is the common case.

### 4.5 `js/obd/obd.js` (B)
```js
export class OBD {
  constructor(elm, { now?: () => number } = {})
  async getSupportedPids(mode = 1): Promise<number[]>          // walks 00, 20, 40… bitmaps; union of ECUs
    // Mode 01 also fills supportedByEcu (Map<ecu|null, number[]>, ascending; key null with headers off).
  supportedByEcu: Map<string|null, number[]>
  get engineEcu(): string|null                                   // = elm.engineEcu
  async readPids(pids: number[]): Promise<Map<number, { value: number|null, raw: number[], ecu: string|null }>>
    // CAN + multiPid: groups of up to 6 per request (mode 01), parses the concatenated payload using
    // PIDS[pid].bytes. Otherwise one request per PID. Values decoded with pids.js. Pseudo PID 0x1001 = ATRV.
    // With physical addressing on, PIDs that only another ECU supports are requested apart, with scope 'all'.
  async readDtcs(kind = 'stored' /* 'stored'|'pending'|'permanent' */): Promise<{ codes: { code, ecu, description }[], error }>
  async clearDtcs(): Promise<
      { ok: true, error: null }
    | { ok: false, partial: true, error: { code: 'PARTIAL', message /* pt-BR, names the refusing ECUs */, nrc },
        cleared: string[], refused: { ecu: string|null, nrc: number }[] }   // some ECUs cleared, others refused
    | { ok: false, error /* NEGATIVE_RESPONSE or other */, refused?: { ecu, nrc }[] }>
    // On partial, the UI shows the message as a warning and reads the codes again.
  async readMonitorStatus(): Promise<{ mil: boolean, dtcCount: number, ignition: 'spark'|'compression',
                                       monitors: { key, name /* pt-BR */, available: boolean, complete: boolean }[] } | null>
  async readFreezeFrame(): Promise<{ dtc: string|null, values: Map<number, { value, raw }> } | null>
  async readVehicleInfo(): Promise<{ vin: string|null, calibrationIds: string[], cvns: string[], ecuName: string|null }>
}
export class LivePoller {
  constructor(obd, { onSample: (t: number, values: Map<number, number|null>) => void,
                     onStats?: (s: { cyclesPerSec, requestsPerSec, lastCycleMs, errors }) => void,
                     onError?: (err: { code, message }) => void, now?: () => number })
  setPids(fastPids: number[], slowPids: number[] = [])   // slow ones every 10th cycle; 0x1001 (ATRV) at most every 5 s
  start(): void              // single loop; no-op if running
  async stop(): Promise<void>    // resolves after the in-flight request
  async pause(): Promise<void>   // idem, then idle until resume()
  resume(): void
  get running(): boolean
}
```
After 5 consecutive request failures `LivePoller` calls `onError` (with `DISCONNECTED` or the last error) and keeps
trying with backoff unless stopped. Transport closed → `onError({code:'DISCONNECTED'})` and stop. While any OBD
PID is polled, a successful ATRV does not reset the failure count (with the ignition off the adapter still
answers ATRV): onError fires once per outage, and the voltage still reaches onSample.

### 4.6 `js/obd/pids.js` (A1, pure)
```js
/** PidDef = { pid: number, key: string, name: string /* pt-BR */, short: string /* tile label */,
 *   unit: string, bytes: number, decode: (d: number[]) => number|null, decodeExtra?: (d) => object,
 *   min?: number, max?: number, decimals: number, type: 'number'|'enum'|'bitfield',
 *   chartable: boolean, category: string /* pt-BR group */, labels?: Record<number,string> } */
export const PIDS: Record<number, PidDef>     // Mode 01 PIDs 0x00–0xA6 that are standardized, at least
  // 01 04 05 06 07 08 09 0A 0B 0C 0D 0E 0F 10 11 12 13 14-1B 1C 1D 1E 1F 21 22 23 24-2B 2C 2D 2E 2F
  // 30 31 32 33 34-3B 3C-3F 41 42 43 44 45 46 47 48 49 4A 4B 4C 4D 4E 4F 50 51 52 53 54 55-58 59 5A 5B 5C
  // 5D 5E 5F 61 62 63 8E A4 A6 — formulas per SAE J1979 / ISO 15031-5. Bitmap PIDs 00/20/40/…: type 'bitfield', chartable false.
export const PSEUDO = { ADAPTER_VOLTAGE: 0x1001, FUEL_RATE_LH: 0x2001, ECONOMY_KML: 0x2002, TRIP_DISTANCE_KM: 0x2003 }
  // PIDS also contains defs for these pseudo PIDs (bytes 0, decode null) so the UI can label them.
export function decodePid(pid: number, data: number[]): number|null
export function formatValue(pid: number, value: number|null): string   // pt-BR, uses decimals/labels; null → '—'
export function bitmapToPids(base: number, data: number[]): number[]
export const OBD_STANDARDS: Record<number,string>   // PID 1C values, pt-BR, incl. 28 'OBDBr-1', 29 'OBDBr-2'
export const FUEL_TYPES: Record<number,string>      // PID 51 values, pt-BR
export const DEFAULT_DASHBOARD: number[]            // [0x0C, 0x0D, 0x05, 0x04, 0x11, 0x0B, 0x10, 0x0F, 0x0E, 0x06, 0x07, 0x42, 0x2F]
export const CATEGORIES: string[]                   // display order of categories
```
`data` = the data bytes after mode and PID bytes. `decode` returns `null` for "not available" encodings
(e.g. O2 trim byte `0xFF`).

### 4.7 `js/obd/dtc.js` (A1) and `js/obd/dtc-db.js` (A2)
```js
// dtc.js
export function decodeDtcBytes(b1: number, b2: number): string          // 'P0133'
export function describeDtc(code: string): { code, description: string, system: string, generic: boolean, severityHint: 'alta'|'media'|'baixa'|null }
  // description from DTC_DB; unknown → generic text by family, e.g. 'Código específico do fabricante (P1xxx)'.
export function dtcFamily(code): string     // 'Motor e transmissão', 'Chassi', 'Carroceria', 'Rede de comunicação'
// dtc-db.js
export const DTC_DB: Record<string, string>   // 'P0133': 'Sonda lambda (banco 1, sensor 1) – resposta lenta'
```
A2 scope: all standardized generic SAE J2012 / ISO 15031-6 codes it can write accurately — P0000–P0999 (target
≥ 600 entries), common P2xxx generic codes, U0001–U0300 network codes, a few generic C0/B0 codes. pt-BR,
concise (≤ 90 chars), technical but understandable. Accuracy over quantity: omit codes you are not sure of.

### 4.8 Simulator `js/sim/simulator.js` (C, pure)
```js
export class CarSimulator {
  constructor({ protocol = '6', adapter = 'genuine' /* 'genuine' | 'clone' | 'stn' */, ignition = true,
                engineRunning = true, ecus = ['engine', 'transmission'], hasMaf = false, vin = '9ZZTESTE0XX000001',
                dtcs = { stored: ['P0133', 'P0420'], pending: ['P0300'], permanent: ['P0420'] },
                clock = () => Date.now(), seed = 1 } = {})
  handle(line: string): { response: string, delayMs: number }   // full adapter output incl. echo/CRs/'>'
  setIgnition(on: boolean): void
  setEngineRunning(on: boolean): void
  get state(): object      // current physical values (rpm, speedKmh, coolantC, …) for debugging/tests
}
```
- Emulates all AT commands from 3.1 plus `ATD`, `ATWS`, `ATE0/1`, `ATL0/1`, `ATS0/1`, `ATH0/1`, `ATAT0/1/2`,
  `ATST hh`, `ATSP h`/`ATSP Ah`/`ATTP h`, `ATSH xxx`, `ATCRA xxx`/`ATCRA`, `ATCAF0/1`, `ATDP`, `ATDPN`, `ATRV`,
  `ATI`, `AT@1`, `AT@2`, `ATIGN`, `ATKW`, `ATRD`, `ATAMC`, `ATCS`, `ATPC`, `STI` (stn profile only). Unknown → `?`.
- `adapter: 'clone'` answers `ATI` with `ELM327 v2.1` but behaves like a limited v1.x: `?` for v1.4+/v2.x-only
  commands and for the response-count digit.
- Ignition off: OBD requests → `SEARCHING...` + `UNABLE TO CONNECT` (CAN) / `BUS INIT: ...ERROR` (K-line);
  `ATRV` ≈ 12.4 V; `ATIGN` → `OFF`. Ignition on + engine off: ECU answers, RPM 0, speed 0, ≈12.2 V.
- Engine running: a repeating ~3 min city driving cycle (idle, accelerate through gears to 60 km/h, cruise,
  80–100 km/h stretch, braking, stop) with coherent RPM/speed/gear, throttle, MAP (≈30 kPa idle, up to ≈95 kPa),
  load, MAF (only if `hasMaf`), coolant warming 30→90 °C, IAT, timing advance, STFT/LTFT, switching front O2
  (0.1–0.9 V), rear O2 ≈0.65 V, voltage ≈14.1 V, fuel level slowly dropping, baro ≈93 kPa, ambient 25 °C, run time,
  distance since codes cleared, PID 01 monitor status (MIL on when stored DTCs exist), PID 1C = 29 (OBDBr-2).
  PIDs 0x51 and 0x52 unsupported by default (most Brazilian flex ECUs do not report them).
- `simOptions.delayScale` (default 1) multiplies every delay so tests can run fast (e.g. 0.05).
- Engine ECU supports a realistic set (no 0x10 unless `hasMaf`); transmission ECU `7E9` supports few PIDs
  (bitmap) and mode 03 (no codes). Modes 01 02 03 04 07 09 0A implemented with the payloads of 3.6, all
  formatted per current `H`/`S`/`L`/`E` settings and protocol (CAN SF/FF/CF with padding, K-line headers +
  checksum). Mode 04 clears stored/pending (not permanent) and turns the MIL off. `ATSH 7E0` → only the engine answers.
- Delays: AT ≈ 5–15 ms, OBD ≈ 40–80 ms, search ≈ 1.5 s, ATZ ≈ 600 ms. Deterministic given `seed` and `clock`.

### 4.9 `js/obd/fuel.js` (E, pure)
```js
export const FUELS: Record<string, { label, afr, densityKgL, unit: 'L'|'m³', note }>
  // 'gasolina_c'   Gasolina comum/aditivada E30 (Brazilian blend since 01/08/2025: 70% gasoline A + 30% anhydrous ethanol)
  // 'gasolina_premium' (E25), 'etanol' (hydrated ethanol EHC), 'flex' (mix, see blend), 'gnv' (natural gas, m³)
export function blendGasEthanol(ethanolShare /* 0..1 by volume of hydrated ethanol in the tank, rest gasolina_c */): { afr, densityKgL }
export function fuelFromEthanolPercent(pct /* PID 0x52 */): { afr, densityKgL }
export function airMassFromMap({ rpm, mapKpa, iatC, displacementL, ve = 0.85 }): number   // g/s, speed-density
export function fuelRateLph({ mafGs, afr, densityKgL, lambda = 1, correction = 1 }): number
export const CORRECTION_MIN = 0.5, CORRECTION_MAX = 2     // range of the correction factor the app applies
export const TRIP_SNAPSHOT_VERSION = 1
export class TripComputer {
  constructor({ fuel: string, ethanolShare?: number, displacementL: number, ve: number, correction: number, pricePerUnit: number },
              { now?: () => number } = {})                // now: epoch ms for startedAt
  update(sample: { t: number, speedKmh?: number, mafGs?: number, mapKpa?: number, rpm?: number, iatC?: number,
                   lambda?: number, fuelRateLph?: number /* PID 5E */, ethanolPct?: number, fuelCut?: boolean }): void
  get state(): { startedAt, durationS, distanceKm, fuelUsed, avgKmPerUnit, instKmPerUnit|null, instRatePerHour, cost,
                 idleFuelUsed, method: 'maf'|'map'|'pid5e'|null, unit: 'L'|'m³' }
  reset(): void                                           // also sets startedAt = now()
  setConfig(partialConfig): void                          // a change of unit (L ↔ m³) zeroes the fuel totals
  snapshot(): { version: 1, startedAt, unit, durationS, distanceKm, fuelUsed, distanceWithFuelKm, idleFuelUsed,
                idleTimeS, gaps, method }                 // JSON-safe; main.js keeps it in localStorage
  restore(snapshot): boolean   // validates every field (false = nothing changed); restores totals, startedAt and
                               // method, never integrates the time the app was closed
}
export function suggestCorrection({ estimated, actual, current = 1 }): { raw: number|null, value: number, inRange: boolean }
  // raw = current × actual ÷ estimated (null on bad input); value = raw clamped to [MIN, MAX], 4 decimals
export function correctionFromFillUp({ estimated, actual, current }): number   // = suggestCorrection(...).value
```
Document AFR/density assumptions in comments (gasoline A ≈14.6–14.7, anhydrous ethanol ≈9.0, hydrated
ethanol ≈8.4 with ~93.8 % m/m ethanol). Integrate with trapezoids; skip gaps > 5 s; EMA smoothing (~2 s) for
the instantaneous figure; below 3 km/h the instantaneous economy is `null` (show L/h instead).

### 4.10 `js/data/settings.js` (E, pure; localStorage when available, memory otherwise)
```js
export const DEFAULT_SETTINGS = {
  connection: { method: 'serial-bt' /* 'serial-bt' | 'serial-any' | 'ble' | 'sim' */, baudRate: 38400,
                protocol: '0', lastProtocol: null, multiPid: true, responseCount: true, physical: true, headers: true },
  dashboard: { pids: [/* DEFAULT_DASHBOARD */], slowPids: [0x05, 0x0F, 0x2F, 0x46, 0x33, 0x1001] },
  // fuel, ethanolShare, pricePerUnit and correction are also written by the server (GET /vehicle-settings,
  // see 4.15): the server always wins, so a local edit lasts until it publishes a new version.
  vehicle: { label: '', fuel: 'flex', ethanolShare: 0.5, displacementL: 1.0, ve: 0.85, correction: 1.0, pricePerUnit: 6.29 },
  ui: { keepScreenOn: true, chartWindowS: 60 },
  sim: { adapter: 'genuine', protocol: '6' }
}
export function loadSettings(): typeof DEFAULT_SETTINGS     // deep-merged with defaults
export function saveSettings(s): void
export function updateSettings(patch: object): typeof DEFAULT_SETTINGS   // deep merge + save
export function resetSettings(): typeof DEFAULT_SETTINGS
```

### 4.11 `js/data/store.js` (E, browser IndexedDB)
DB `obd-livre`, version 1. Stores: `sessions` (keyPath `id`, autoIncrement) and `chunks` (keyPath
`['sessionId','seq']`, index `bySession`).
```js
export async function openStore(): Promise<Store>
// Store:
//   createSession({ startedAt, vehicle: { label, vin, protocol /* name, ≤ 100 chars */, protocolCode? /* ≤ 8 chars */ },
//                   columns: [{ id /* pid or pseudo */, key, name, unit, decimals }] }): Promise<number>
//   appendFrames(sessionId, seq, frames: Array<[t, ...values]>): Promise<void>
//   endSession(sessionId, { endedAt, frameCount, summary? }): Promise<void>
//   listSessions(): Promise<SessionMeta[]>          // newest first
//   getSession(id): Promise<SessionMeta>
//   getFrames(sessionId): Promise<Array<[t, ...values]>>
//   renameSession(id, label): Promise<void>
//   deleteSession(id): Promise<void>
//   importSession(meta, frames): Promise<number>
//   estimate(): Promise<{ usage, quota } | null>
export class Recorder {
  constructor(store, { vehicle, columns, flushEveryMs = 5000, now })
  async start(): Promise<number>        // sessionId
  push(t: number, values: Array<number|null>): void   // aligned with columns
  async stop(summary?): Promise<SessionMeta>
  get sessionId(), get frameCount(), get startedAt(), get recording()
}
```
Flushes automatically every `flushEveryMs` and on `stop()`. Survives page reload partially (chunks already flushed).

### 4.12 `js/data/export.js` and `js/data/stats.js` (E)
```js
// export.js
export function framesToCsv(meta, frames, { variant = 'br' /* 'br' → ';' + decimal comma + UTF-8 BOM | 'intl' → ',' + '.' */ }): string
  // columns: data_hora (local time: 'br' → DD/MM/AAAA HH:mm:ss; 'intl' → YYYY-MM-DD HH:mm:ss.SSS; empty when
  // out of the Date range), t_s (seconds since start, 3 decimals), then '<name> (<unit>)' per column
export function sessionToJson(meta, frames): string
export function parseSessionJson(text): { meta, frames }      // validates; throws Error(pt-BR) when invalid
export function csvFilename(meta, variant): string             // obd-livre_2026-12-04_23-10_<label>.csv (safe chars)
export function downloadText(filename, text, mime): void       // browser: Blob + <a download>
export async function shareText(filename, text, mime): Promise<boolean>   // Web Share with files when available
export function diagnosticReportText(report): string           // plain-text report for the diagnostic wizard
// stats.js
export function columnStats(frames, colIndex): { min, max, avg, last, count }
export function downsampleMinMax(points: Array<[t, v]>, buckets: number): Array<[t, v]>
export function formatDuration(ms): string        // '1 h 02 min', '3 min 05 s', '12 s'
export function formatNumberBR(v, decimals): string
```

### 4.13 `js/ui/chart.js` (F, browser) + `js/ui/chart-math.js` (F, pure)
```js
export class TimeChart {
  constructor(container: HTMLElement, { series: SeriesDef[], live = false, windowMs = 60000,
              laneHeight = 84, timeMode = 'clock' /* 'clock' | 'elapsed' */, onCursor?: (t, values) => void })
  // SeriesDef = { key, label, unit, color, decimals = 1, min?, max? }
  setSeries(series): void            // keeps data of keys that remain
  push(key, t, v): void              // live append (v may be null = gap); trims to window (+ margin)
  setData(key, points: Array<[t, v]>): void
  setLive(live: boolean): void; setWindow(ms): void
  zoomTo(t0, t1): void; resetZoom(): void
  clear(): void; destroy(): void
}
```
Canvas, stacked lanes (one per series, own y-axis with min/max labels and current/cursor value), shared time axis,
devicePixelRatio aware, ResizeObserver, rAF-throttled rendering, min/max downsampling when points exceed
2× pixel width, gaps for nulls. Interaction: hover/touch crosshair across lanes; wheel zoom + drag pan (mouse);
pinch zoom + one-finger pan (touch, when not live); double-click/double-tap resets. Colors from series; grid/text
colors from CSS custom properties on the container (`--chart-grid`, `--chart-text`, `--chart-bg`) with dark defaults.

### 4.14 PWA shell (G)
- `manifest.webmanifest`: name "OBD Livre", short_name "OBD Livre", `start_url: "./"`, `scope: "./"`,
  display standalone, theme `#0b1220`, background `#0b1220`, icons 192/512 PNG + maskable 512 + SVG, lang pt-BR.
- `sw.js`: versioned cache; precache the app shell (list of files in section 2 + index.html, css/app.css,
  js/main.js and js/ui/*.js the lead creates: `dom.js`, `connect-view.js`, `dashboard-view.js`, `charts-view.js`,
  `dtc-view.js`, `trip-view.js`, `terminal-view.js`, `settings-view.js`, `diag-wizard.js`, `gauges.js`);
  precache failures must not break install (cache what exists); then stale-while-revalidate for same-origin GETs;
  delete old caches on activate; respond to a `SKIP_WAITING` message.
- `js/pwa.js`: `export function registerServiceWorker({ onUpdateReady }) ` (no-op when unsupported or on
  `file:`), `export function applyUpdate()`, `export function listenInstallPrompt(onAvailable)` → returns
  `promptInstall()`.
- `tools/make-icons.mjs`: pure Node (zlib) PNG encoder drawing the icon procedurally (dark rounded square,
  gauge arc + needle in cyan/green); writes `icons/icon-192.png`, `icons/icon-512.png`,
  `icons/icon-maskable-512.png`, `icons/icon.svg`. Run it so the icons exist.
- `tools/serve.mjs`: static server on `127.0.0.1:${PORT||8080}` with correct MIME types (js → text/javascript,
  webmanifest, svg, png, css, html, json), `Cache-Control: no-cache`, path-traversal safe, prints the URL.
- `iniciar.bat`: starts the server and opens `http://localhost:8080` in Chrome (fallback Edge/default browser).
- `.nojekyll` for GitHub Pages. All paths relative so the app works under `https://user.github.io/repo/`.

### 4.15 Drives and the integration (`js/main.js`, `js/data/sync.js`, `server/`)
- **Drive** = one connection to the car, until ignition off or disconnect (never on the simulator).
  `App#beginDrive` keeps the trip computer totals at the start, the car counters (0x31 / 0xA6: first and
  last reading of the drive) and the max speed. `App#endDrive` builds the trip with the exported pure
  `buildTripRecord(drive, { totals, endedAt, unit, method, vehicle, vin })` (null under 0.1 km and 2 min;
  endedAt never before startedAt) and queues it with `queueTrip`.
- **Persistence:** localStorage `obd-livre:trip` (TripComputer snapshot) and `obd-livre:drive` (the drive in
  progress plus `vin` and `lastSeenAt`), both written by `App#saveTrip` every 15 s while samples arrive and
  on hide/pagehide. At startup `App#recoverDrive` (after `restoreTrip`) validates a leftover drive with the
  exported `parseSavedDrive`, queues it ending at `lastSeenAt`, and always removes the key: a drive the
  system killed still reaches the API, never twice (same id).
- **Sending:** `syncNow` sends the queue (`obd-livre:sync-queue`, up to `MAX_QUEUE` trips) in order:
  API mode `POST <url>/api/v1/trips` with the Bearer token, webhook mode `POST <url as typed>` with
  `{ type: 'trip', source: 'obd-livre', trip }`. A trip the server refuses for good (API: 400 with
  `error.code` validation_error; webhook: 400/409/410/413/415/422) moves to `obd-livre:sync-rejected`
  (shown in Ajustes → Integração, to resend or discard); any other failure stops the run and keeps the
  queue. Triggers: end of a drive, 3 s after start, back to the foreground, every 2 min while open
  (`App#startAutoSync`) and the `online` event; `App#autoSync` does nothing without configuration or
  with automatic sending off, and at most once a minute. It runs with an empty queue too, because that
  is also how the server's settings come in (below).
- **Settings decided by the server** (API mode): at the end of each `syncNow` run that was not stopped
  by a failure — including a run of the cycle with the queue already empty, so a new price reaches the
  app without a trip to send — `pullServerSettings` reads `GET /vehicle-settings` and `applyServerSettings` writes
  `vehicle.fuel`, `ethanolShare`, `pricePerUnit` and `correction` with `updateSettings`, with no
  question asked — the server always wins, and there is no conflict resolution. The answer's `version`
  is a hash of those four values only: the applied one is kept in `obd-livre:server-settings` and
  nothing happens while it is the same, so between fill-ups the app is silent. `planServerSettings` is
  the pure part (it drops a value out of range, a fuel the app does not know, and a factor measured in
  another unit than the fuel in use) and gives the pt-BR "antes → depois" lines the Integração card and
  the toast show. A failure reading them never becomes an error of the queue. `syncNow` returns
  `vehicle`, which the Integração card turns into `app.updateVehicle` so the live trip computer sees
  the new values.
- **Server** (`server/`, docs/API.md): `api.js` routes + validation, `store.js` db.json (atomic writes,
  daily copy `db.json.bak-AAAA-MM-DD`, refuses to start on a damaged file), `summary.js` the pure math of
  GET /summary, /calibration, /briefing and /vehicle-settings (tank intervals, the car's km from the
  fill-up odometer or the trips' counters, km driven without the app, the briefing's ready pt-BR
  sentences, the tank's fuel mix from the fill-ups), `openapi.js` the OpenAPI 3.1 document every
  response is tested against. `POST /trips` and `POST /fillups` share one rule: the same `id` merges
  field by field (absent keeps, `null` clears, required only on creation).
- **Deployment:** on Windows, `iniciar-api.bat` (restarts the server after an unexpected exit). On an
  always-on Linux box, `deploy/docker` (docs/SERVIDOR.md): a `node:24-slim` container bound to
  127.0.0.1:8642, the code mounted read-only, data in `/srv/data/obd-livre`, the token and
  `OBD_API_PUBLIC_URL` in `/srv/secrets/obd-livre.env`, TZ America/Sao_Paulo (dates without an offset
  are local time), and HTTPS for the phone and the bot through Tailscale Serve on port 8642.
  `instalar.sh` is idempotent: choices come from the environment, then the stack `.env` of the last run
  (found through `deploy/docker/.stack`), then the /srv defaults; the token is kept unless `--novo-token`;
  a Windows `config.json` in the data folder is adopted only on the first install and is then renamed
  `config.json.antigo`, so an old token never comes back. `atualizar.sh` runs inside `main` because its
  own `git pull` may replace it. `tests/deploy.test.js` checks the compose file and the scripts agree
  and runs the real installer against fake docker/tailscale/curl (bash needed: `OBD_TEST_BASH` on Windows).
