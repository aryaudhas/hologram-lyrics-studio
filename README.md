# Hologram Lyrics Studio — ESP32-C3 SuperMini + 1.3″ TFT

A local web app and ESP32 firmware that show synced Spotify lyrics on a
240×240 screen. With a beam-splitter cube on the screen, the picture floats
above it like a small hologram. The screen can also show a spinning Earth
globe, the solar system, or a blue Iron Man hologram.

The web page draws each 240×240 frame. The ESP32-C3 SuperMini shows the same
frame on the real TFT over the USB-C cable. The cable supplies power and
carries the picture, so the board stays plugged into the PC.

## Parts

| Qty | Part | Notes |
| --- | --- | --- |
| 1 | ESP32-C3 SuperMini | Native USB-C. |
| 1 | 1.3″ TFT, 240×240, ST7789, SPI | Most are 7-pin: `GND VCC SCL SDA RES DC BLK`. Some add `CS`. |
| 1 | Beam-splitter cube | Optical only: no wires. Sits on the TFT glass. |
| 7 | Jumper wires | Short wires work best. |
| 1 | USB-C **data** cable | Power, upload, and frames. Some charge-only cables do not work. |

## Wiring

Use **3.3 V only**. On this TFT, `SCL` and `SDA` are SPI pins, not I²C.

| TFT pin | ESP32-C3 SuperMini pin | Job |
| --- | --- | --- |
| VCC | `3V3` | 3.3 V power |
| GND | `GND` | Ground |
| SCL | `GPIO4` | SPI clock |
| SDA | `GPIO6` | SPI data |
| RES | `GPIO0` | Reset |
| DC | `GPIO1` | Data / command |
| BLK | `GPIO3` | Backlight |
| CS (if present) | `GPIO7` | Chip select; set `TFT_CS` to `7` in the sketch |

Do not use GPIO2, GPIO8, or GPIO9 (boot pins).

## Setup on a laptop

Do these steps one time on each laptop.

1. **Install Python 3.11 or newer** (tested on Windows with Python 3.14).
   On Windows, tick **Add python.exe to PATH** in the installer.
2. **Get this project**:
   ```bash
   git clone https://github.com/aryaudhas/hologram-lyrics-studio.git
   cd hologram-lyrics-studio
   ```
   No Git? On the GitHub page, press **Code > Download ZIP** and unpack it.
3. **Install the Python packages**, from the project folder:
   ```bash
   python -m pip install -r requirements.txt
   ```
   On Windows this also installs the `winrt` packages. The app uses them to
   read the Spotify desktop app on this PC. On macOS and Linux, use the
   **Spotify account** source.
4. **Start the web app**, from the project folder:
   ```bash
   python app/server.py --port 50731
   ```
   Keep this window open while you use the display.
5. **Open the app on the laptop** in Chrome or Edge:
   `http://127.0.0.1:50731/`
   USB connect works only in Chrome or Edge at this local address.
6. **Plug the ESP32 into this laptop by USB-C.** In the app, press
   **Connect ESP32** and pick the board's USB serial port. The status line
   turns green. The real TFT now mirrors the simulated screen.
   The board keeps the firmware after you move it to another laptop. You do
   not need to upload it again. For a new board, see
   [Compile the firmware](#compile-the-firmware-new-board-only).
7. **Pick the sound source.**
   - **This PC** (Windows only): play a song in the Spotify desktop app.
     No login is needed.
   - **Spotify account** (any laptop, phone, or web player): open the
     [Spotify Developer Dashboard](https://developer.spotify.com/dashboard),
     sign in, and press **Create app**. If you already made an app for this
     project, open it instead. Add this exact **Redirect URI**:
     `http://127.0.0.1:50731/` (the web app shows it too). Copy the app's
     **Client ID**, paste it in the web app, and press **Connect Spotify**.
     No client secret is needed. The login stays in that browser only, so
     connect once on each laptop.
   - **Song by hand**: search a song, type its title, or load an audio file.
8. **Use the app.** Use the **Lyrics / Earth globe / Solar system /
   Iron Man suit** menu to change the screen. **Flip ↔** and **Flip ↕** mirror
   the picture on the preview and on the real TFT. Keep the app tab open in
   Chrome: it keeps running when you switch to other tabs, but closing the tab
   stops the display.

To use a phone as the full-screen cube view, start the server on the LAN with
`python app/server.py --host 0.0.0.0 --port 50731` and open
`http://<LAPTOP-IP>:50731/?screen=1` on the phone.

## Compile the firmware (new board only)

A board that was set up before keeps the sketch when you move it to another
laptop. Upload the sketch again only for a new board or a firmware change.

Open [`firmware/hologram_display/hologram_display.ino`](firmware/hologram_display/hologram_display.ino)
in the Arduino IDE. Select **ESP32C3 Dev Module**, set **USB CDC On Boot**
to **Enabled**, and install **Adafruit GFX Library** plus
**Adafruit ST7735 and ST7789 Library**. Upload. Full steps and fixes are in
[`firmware/hologram_display/README.md`](firmware/hologram_display/README.md).

## Files

| Path | Use |
| --- | --- |
| `firmware/hologram_display/` | ESP32-C3 firmware, wiring, upload steps, and fixes |
| `app/server.py` | Local Flask server (lyrics, song search, PC Spotify sync) |
| `app/pcmedia.py` | Reads the Spotify desktop app on Windows (no login) |
| `app/static/` | Web app: 240×240 canvas, animations, ESP32 USB sender |
| `requirements.txt` | Python packages the app needs |

## Credits

- Earth texture (`app/static/earth_tex.bin`): converted from a public ESP32
  Earth-globe sketch.
- Iron Man frames (`app/static/suit/`): rendered from the Iron Man Mark VII
  model in [ishaan1013/jarvis](https://github.com/ishaan1013/jarvis).
- Font: Indie Flower, SIL Open Font License (see `app/static/fonts/OFL.txt`).
