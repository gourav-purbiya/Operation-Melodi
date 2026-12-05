# 🚙 Operation Melodi: The 3-Wave Gyro Mahasangram

An HD-2D / angled 3D arcade highway shooter built for our college hardware-game jam, playable via **keyboard** or a custom **ESP32 + MPU6050 motion controller** over **Bluetooth Classic (wireless)** and **USB Web Serial (wired)** with 2-way haptic feedback.

---

## 🎮 Game Overview

**Rahool** has sped off down the highway with **Melony** in his armored campaign jeep! Take the wheel of **Mody's** turret-mounted jeep across **3 escalating waves**, dodge rally bikers and sonic campaign vans, collect randomized power-ups, and defeat Rahool in a 3-phase final showdown to rescue Melony.

### Key Features
* **3 Distinct Highway Waves:**
  1. **Wave 1 — Burning City Highway:** Weave through aggressive Youth Wing Bikers flanked by burning skyscrapers, rising smoke plumes, and glowing embers, ending with a Rahool barricade ambush.
  2. **Wave 2 — Scenic Jungle Expressway:** High-speed forest highway run introducing armored **Loudspeaker Campaign Vans** that fire slowdown soundwaves, followed by a second Rahool ambush.
  3. **Wave 3 — Grand National Twilight Expressway (Final Boss Showdown):** Survive an intense pre-boss highway gauntlet before facing **Rahool's 3-Phase Boss Fight** (escort summons, telegraphed megaphone beams, crate barrages, and Enraged Phase 3) leading into an extended multi-step rescue ending.
* **Live `2D ↔ 3D` Camera Toggle:** Switch instantaneously between classic **Top-Down HD-2D** and an **Angled 3D Chase-Camera** anytime (even mid-battle) via the HUD button or the `V` key.
* **Jeep Power-Ups & Randomized Voice Lines:** Collect **Triple-Spread Cannon**, **Armor Shield**, **Mega Blast Special**, and **Chai Repair Kits (+25% HP)**—each pickup triggers a shuffled, non-repeating Mody voice line and layered Web Audio SFX.
* **2-Way Hardware Integration:** Real-time tilt steering (`Direct 3-Lane Tilt` or `Flick Mode`) + live jeep banking synced to an **MPU6050 gyro/accelerometer**, with physical vibration/buzzer feedback sent back from the game to the ESP32.

---

## 📁 Project Structure

```text
highway-rescue/
├── index.html                        # Entry point, HUD layout, and canvas container
├── style.css                         # Arcade UI, HUD frames, overlays, and responsive styling
├── graphics.js                       # Dual 2D/3D rendering engine, procedural textures, VFX & cutscenes
├── audio.js                          # Web Audio API mixer, EQ/speed tweaks, BGM ducking & synth fallbacks
├── game.js                           # 3-wave progression, boss AI, collisions & Web Serial controller
├── esp32_bluetooth_controller.ino    # Firmware for ESP32 + MPU6050 (Bluetooth SPP + USB Serial)
├── audio/                            # Local MP3 meme & voice pack
└── README.md                         # Project documentation# Operation-Melodi
