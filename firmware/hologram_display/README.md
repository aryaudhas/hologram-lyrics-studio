# Hologram display firmware (ESP32-C3 SuperMini + 1.3″ ST7789 TFT)

This sketch makes the real 240×240 TFT show the same picture as the
**Hologram Lyrics Studio** web page: lyrics, Earth globe, solar system, and
the Iron Man hologram. The board stays plugged into the PC by USB-C. The same
cable supplies power and carries each frame.

## 1. Wire the TFT

Use **3.3 V only**. The TFT labels `SCL` and `SDA` are SPI pins here, not I²C.

| TFT pin | ESP32-C3 SuperMini pin | Job |
| --- | --- | --- |
| VCC | `3V3` | 3.3 V power |
| GND | `GND` | Ground |
| SCL | `GPIO4` | SPI clock |
| SDA | `GPIO6` | SPI data |
| RES | `GPIO0` | Reset |
| DC | `GPIO1` | Data / command |
| BLK | `GPIO3` | Backlight (on in the sketch) |
| CS (only if your module has it) | `GPIO7` | Chip select (see below) |

Most 1.3″ modules have 7 pins and **no CS pin**. That is the default in the
sketch (`#define TFT_CS -1`). If your module has a `CS` pin, wire it to
`GPIO7` and change the line in the sketch to:

```cpp
#define TFT_CS   7
```

Do not use GPIO2, GPIO8, or GPIO9. They are boot pins.

## 2. Upload the sketch

1. Install the Arduino IDE.
2. Add ESP32 support if you do not have it yet: **File > Preferences >
   Additional boards manager URLs**:
   `https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json`,
   then install **esp32 by Espressif Systems** in Boards Manager.
3. In Library Manager, install these two libraries (accept the dependencies
   when asked):
   - **Adafruit GFX Library**
   - **Adafruit ST7735 and ST7789 Library**
4. Keep `hologram_display.ino` in a folder named `hologram_display`. Open it.
5. Pick these settings in **Tools**:
   - **Board:** `ESP32C3 Dev Module`
   - **USB CDC On Boot:** `Enabled` (needed: the picture comes over USB;
     the sketch shows a compile error if this setting is `Disabled`)
   - **Flash Size:** `4MB (32Mb)`
   - **Partition Scheme:** `Default 4MB with spiffs`
6. Plug the board into the PC by USB-C, pick its port, and click **Upload**.
   If upload fails, hold **BOOT**, press **RESET**, release **BOOT**, then
   upload again.

After upload, the screen turns black. It is ready for frames.

## 3. Send the picture from the web app

1. On the PC, open the app in **Chrome or Edge**:
   `http://127.0.0.1:50731/` (the local address; not the phone LAN address).
2. Keep the ESP32 plugged into this PC by USB-C.
3. Press **Connect ESP32** in the app. Pick the board's USB serial port in the
   list (it often shows as `USB Serial Device` or `ESP32-C3`).
4. The line under the button turns green after the board answers its first
   frame: **Connected. The real screen mirrors the preview.** The TFT now
   shows whatever the simulated screen shows.

Keep the app tab open in Chrome while you use the display. You can switch to
other tabs: the app keeps drawing and sending frames in the background. If you
close the tab, the TFT stops updating.

The **Flip ↔** and **Flip ↕** buttons also flip the picture on the real TFT.
The ESP32 connection is not saved: after a page reload, press **Connect ESP32**
again.

## If it does not work

| What you see | What to do |
| --- | --- |
| `USB connect needs Chrome or Edge…` | Open the local address `http://127.0.0.1:50731/` in Chrome or Edge on the PC. Phone browsers cannot use USB. |
| `No reply from the ESP32` | Pick the right serial port. In the Arduino IDE, set **Tools > USB CDC On Boot > Enabled**, then upload again. Close other serial apps. |
| `Could not connect` | Close the Arduino Serial Monitor or any other app using the port, then try again. |
| White or blank screen | Change `SPI_MODE3` to `SPI_MODE0` in `tft.init(W, H, SPI_MODE3);`, then upload again. |
| Backlight stays off | Check the `BLK` wire to `GPIO3`. You can also wire `BLK` to `3V3`. |
| Colours look wrong or the picture is shifted | Check the `SDA` (GPIO6) and `SCL` (GPIO4) wires. Check that the module is the 240×240 ST7789 1.3″ type. |
| Picture is mirrored in the cube | Press **Flip ↔** in the app. |

The sketch needs no Wi-Fi. It sends one frame at a time: the app waits for the
board's `ACK` before it sends the next frame, so slow frames never pile up.
