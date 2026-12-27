# Lightdrop

Send files from a screen to a camera. One device shows a moving colour pattern;
the other reads it with its camera and rebuilds the files. Nothing goes over a
network, there is no server or account, and everything is encrypted to the one
device you connect to.

**https://playgroundpage.github.io/lightdrop/**

## Use

1. On the receiving device choose **Receive**. It shows a connect code.
2. On the sending device choose **Send**, add files, press **Connect** and point its
   camera at that code. Then press **Show pattern**.
3. On the receiving device press **Start camera** and fill the view with the
   pattern, all four corners in sight.
4. When it finishes, save the files. Stop the sender.

The sender stays connected for more transfers until its page closes. If it has no
camera, or the devices are too far apart to scan, choose **Passphrase** instead.
Light, sound and vibration connect the same way.

The receiver can join at any time and recover from interruptions. Every pattern
carries new information, so nothing has to be shown again in order.

If reading is patchy, move closer, turn the screen brightness up, or lower the
speed on the sender. The speed can change while a transfer runs.

### By light

Choose **Light** to send a short note from a glowing screen or a flashlight to a
camera. Unlike the pattern it needs no aim or focus: the light can be small, out
of focus or bounced off a wall.

| Setting | Bytes a second | Most | Use |
|---|---|---|---|
| Flashlight | 0.5 | 2 KB | Longest reach. Needs a browser that lets pages switch it, such as Chrome on Android |
| Screen | 1.2 | 2 KB | The usual choice |
| Fast screen | 3.7 | 3.2 KB | A clear view of the screen |

The speeds are what simulated cameras received; real reach has not been measured.
The screen changes colour but not brightness (0.3% in the tests), and avoids
saturated red, to stay under the flash limits of WCAG 2.3.1. **The flashlight does
blink, up to four times a second.** Keep it away from anyone sensitive to flashing
lights.

### By sound

Choose **Sound** to send text or a small file from a speaker to a microphone. The
receiver listens for both kinds at once.

- **Music** is a gentle tune, so people nearby know a message is on its way. In
  Far, the message itself picks the notes. In Room and Near, it is carried by soft
  rain behind the music.
- **Silent** (17.5 to 20 kHz) is too high for most adults. Children, some young
  adults and pets may hear it. Turn the media volume to full.

| Setting | Music | Silent | Use |
|---|---|---|---|
| Far | 1.5 bytes/s, 20 KB at most | 3 bytes/s, 24 KB | Longest reach, and the best with echo, noise and movement |
| Room | 37 bytes/s, 64 KB | 14 bytes/s, 48 KB | A few steps apart, quiet room. Keep still when using Music |
| Near | 320 bytes/s, 256 KB | 187 bytes/s, 128 KB | Side by side. Weak against echo |

These figures come from simulated rooms. Reach on real devices depends on their
speaker and microphone, and has not been measured.

### By vibration

For a passphrase, a link or a short note (up to 1,000 bytes), choose
**Vibration**. An Android phone in Chrome buzzes the text out; any phone or laptop
pressed against it picks the buzz up through its microphone. It carries about one
byte a second, so a passphrase takes about a minute with its encryption. iPhones do
not let web pages vibrate, so they can only receive.

## Offline

Open the page once with a connection. When the corner says **Ready offline**, the
whole app is saved on that device: it opens from there and transfers without
internet, in any mode. Do this on both devices before you need it.

- The saved copy always opens first, so a weak or blocked connection cannot hold it
  up. With a connection, a newer version is fetched in the background, checked as a
  whole, and used the next time the app opens.
- Both devices should run the same version. It is under **Details**.
- Install it to keep it: **Install app** in Chrome or Edge. On an iPhone use Share,
  then Add to Home Screen, and open it there once while online. Safari may otherwise
  clear it after a week unused.
- Private windows usually keep nothing.

## Speed

Rates on a 16:10 screen. "Shown" is what the pattern carries. "Received" is what
the simulated cameras in `sim/` recovered; **real phones will differ**.

| Setting | Tiles | Bits per cell | Patterns a second | Shown | Received |
|---|---|---|---|---|---|
| Sturdy | 3 × 2 | 2 | 12 | 25 KB/s | |
| Steady | 5 × 3 | 2 | 15 | 77 KB/s | 77 KB/s, even on a poor camera |
| Fast | 6 × 4 | 3 | 20 | 248 KB/s | 248 KB/s at 30 fps |
| Faster | 8 × 5 | 3 | 20 | 413 KB/s | 413 KB/s at 30 fps |
| Limit | 10 × 6 | 3 | 30 | 930 KB/s | 920 KB/s at 60 fps |

A camera link is good for documents, photos and keys. For hundreds of megabytes
use a cable or a network. One transfer holds up to 350 MB.

## Security

- **No network.** The page's content security policy only allows requests to its
  own address, for its own files. Your files are never part of a request.
- **Always encrypted.** There is no way to send without connecting or choosing a
  passphrase.
- **Connecting.** The receiving page makes an ECDH key pair on P-256 and shows the
  public half as the connect code. The private half cannot be exported and is gone
  when the page closes. For each transfer the sender makes its own key pair, derives
  an AES-256-GCM key with HKDF-SHA-256, and sends its public half along. Someone who
  films both screens from start to finish has two public keys, which do not open
  anything.
- **Scan the right screen.** Connecting is as trustworthy as the code you scan, so
  scan the receiver's own screen, not a picture someone sends you.
- **Check number.** Both screens show the same six digits. They tell the receiver
  that the transfer came from the sender in front of them and not from someone else
  who saw the code. Each guess at a match costs 600,000 PBKDF2 rounds.
- **Passphrase.** AES-256-GCM, key from PBKDF2-SHA-256 with 600,000 rounds and a
  random salt. A recording can be attacked offline, so use the generated passphrase
  (60 random bits) or a long one, and share it by another route.
- **What still shows.** That a transfer happens, how big it is, and for light, sound
  and vibration whether it uses a connection or a passphrase. File names and types
  are encrypted.
- **Cost.** Connecting adds 49 bytes and a passphrase 33. For files that is nothing.
  On the slowest links it is most of the time a short note takes.
- **Checking.** For the camera, SHA-256 over the whole transfer is verified before
  anything can be saved. Encryption also detects any change made on the way.
- **Received names** are stripped of paths, control and text-direction characters.
  Received files are as trustworthy as their sender.

## How it works

1. **Pack.** Files plus a small header, gzipped if that helps, then encrypted.
2. **Fountain code.** RaptorQ (RFC 6330) turns the data into an endless stream of
   packets. Any set about 1% larger than the original rebuilds it.
3. **Frame.** Each packet is protected by the 802.11n LDPC code (1944 bits, rate
   3/4) and fills one plane (green, red or blue) of one 45 × 45 cell tile. Tiles
   decode on their own, so a picture torn by the shutter still delivers most of
   its data.
4. **Read.** The receiver finds four corner patterns, follows the small markers
   to undo lens distortion and hand shake, and samples each cell.
5. **Equalise.** A linear filter, trained on known cells and then on data already
   decoded, undoes blur, colour mixing and white balance. It retrains on every
   frame, so it adapts to each camera and screen.

The light mode (`web/glow.js`) puts data in red and blue, and green keeps the
brightness level. The receiver follows the part of the picture that changes, undoes
the camera's brightness curve, and learns from known symbols how this camera mixes
colours and smears one into the next, much like the pattern reader. It uses the
sound mode's convolutional code, thinned to rate 3/4, and its chunks.

Silent sound (`web/tone.js`) opens each frame with a sweep, found by matched
filter. Far and Room then send one or two tones at a time from a grid, and only
which is loudest matters, so echo and movement do little harm. The receiver counts
the last tone's energy as expected echo and searches for the pitch shift of a
moving hand. Near sends 25 tones at once, two bits in each change of phase.

Musical Far (`web/melody.js`) strikes two notes every 0.15 seconds. Each is one of
eight from the five-note scale of the current chord, which is three bits a note, so
any message stays in harmony. Every frame opens with the same eight-note theme, and
the receiver finds its place by it. Musical Room and Near play a fixed tune, with
84 or 164 quiet tones above it that sound like rain and work like silent Near.

All use a 256-state convolutional code, and frames past the last chunk are random
combinations over GF(256), so any lost frame is replaced by any later one.

The vibration mode (`web/buzz.js`) is separate and plain JavaScript. A motor
starts more sharply than it stops, so each gap between two starts carries two bits
by its length. The receiver splits the sound into bands, scores every moment as a
possible start, and picks the likeliest sequence by dynamic programming. Parts
carry a CRC, and Reed-Solomon parity makes every extra part useful.

| Path | What it is |
|---|---|
| `codec/` | The codec, in Rust, compiled to WebAssembly |
| `web/` | The site: plain HTML, CSS and JavaScript modules, no dependencies |
| `sim/` | A simulated camera: tilt, blur, noise, glare, smeared colour, rolling shutter |
| `tests/` | Full transfer through real browser pages; large transfers |

## Develop

```sh
rustup target add wasm32-unknown-unknown
./build.sh                        # codec -> web/codec.wasm
cargo test --release              # codec and simulated-camera tests
node tests/large.mjs 100          # 100 MB with 20% loss
node tests/connect.mjs            # who can open what
node tests/buzz.mjs               # vibration over simulated motors
node tests/tone.mjs               # sound in simulated rooms
node tests/glow.mjs               # light past simulated cameras
npm i --no-save playwright && node tests/e2e.mjs --camera poor --speed 1
node tests/e2e.mjs --stranger     # filmed by a device that was not scanned
node tests/note-e2e.mjs --link light
node tests/note-e2e.mjs --link sound      # sound through the real pages
node tests/note-e2e.mjs --link vibration
node tests/offline.mjs            # saved copy, dead network, updates
python3 -m http.server -d web     # cameras need https or localhost
```

Measure a change: `target/release/lightdrop-sim link phone 6x4 3 30 10 25 50`
(camera, grid, bits per cell, camera fps, exposure, readout, hold in ms).

For your own copy, run `tools/qr.py https://you.github.io/repo/` to redraw the QR
code on the Send page.

## Licence

MIT. Includes [raptorq](https://github.com/cberner/raptorq) (Apache-2.0) and the
[Inter](https://rsms.me/inter/) typeface (OFL).
