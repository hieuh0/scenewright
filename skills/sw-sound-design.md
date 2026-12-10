---
name: sw-sound-design
description: Multi-layer sound design and loudness mastering rules (voice, Foley, ambience, score, sub-bass, ducking, EBU R128) for Scenewright films, mapped to the film endpoint's mixing options plus optional manual ffmpeg steps; use it when planning or fixing a film's audio.
---

# Sound Design & Audio Mastering — AI Cinematic Soundscapes

Industry standards for multi-layer sound design, automated dynamic ducking, sub-bass rumble synthesis, and EBU R128 loudness mastering for Google Veo 3 (native clip audio), Scenewright TTS narration, a music track you supply, and AI cinematic productions.

---

## 1. Principles of AI Sound Design

> *"Sound is 50 percent of the movie-going experience, and in AI cinema, sound represents 70 percent of perceived reality."* — George Lucas

When generative AI imagery occasionally exhibits synthetic artifacts, a **rich, multi-layered, and physically grounded soundscape** anchors the viewer's subconscious, convincing the brain of physical reality.

---

## 2. The 4-Layer Audio Architecture

Every professional AI cinematic scene must be constructed from four independent acoustic strata:

```
LAYER 1: NARRATOR / DIALOGUE ────► Center (Mid/Mono), Crisp clarity, High presence (+2.5dB to +3.5dB)
LAYER 2: VEO 3 FOLEY & SFX ──────► Discrete impacts, Footsteps, Clashing steel, Bowstring release
LAYER 3: AMBIENCE & ROOM TONE ──► Wind howling, Falling rain, Campfire crackle, Night cicadas
LAYER 4: SCORE & SUB-BASS DRONE ─► Orchestral themes (your music track), War drums, 40-60Hz tactile rumble
```

### Acoustic Balance Matrix:

| Audio Stratum | Generation Source | Role in Scene | Standard Level (Gain Factor) |
|:---|:---|:---|:---|
| **Layer 1: Voice (Dialogue & Narration)** | Scenewright TTS (`/sw-gen-narrator`, voice templates from `/sw-gen-tts-template` or `/sw-import-voice`) | Story progression, emotional anchoring | `1.30 – 1.50` (+2.5dB to +3.5dB) |
| **Layer 2: Foley & SFX (Physical Action)** | Veo 3 Native Audio / SFX Library | Physical weight, combat impact | `0.60 – 0.80` (shares `sfx_volume` with ambience in the film endpoint) |
| **Layer 3: Ambience (World Acoustic)** | Veo 3 Background Audio / Field Recordings | Environmental scale & space | `0.20 – 0.30` (not ducked: same `sfx_volume` as Foley in the film endpoint) |
| **Layer 4: Score & Sub-Bass Drone** | Your music track (`music.path`) & Brown noise | Emotional pulse & visceral tension | `0.35 – 0.50` (Score), `0.60` (Bumper drone) |

---

## 3. Voice-over-Background Level Balance

The most common defect in amateur AI video compiles is **background audio or music drowning out spoken dialogue**.

When dialogue or voice narration is active, ambient sound and background music should sit **-12dB to -15dB** below it. The film endpoint does not duck automatically: it applies fixed gains, so pick `sfx_volume`, `narration_volume` and `music.volume` to keep that gap for the whole film. Foley and ambience come from the same clip audio and cannot be set separately.

### In Scenewright: the film endpoint
`POST /videos/<VID>/film` mixes the layers for you: each scene's clip audio (Veo Foley, SFX and ambience) at `sfx_volume` (default `0.3`), its narration WAV at `narration_volume` (default `1.5`), and an optional score bed under the whole film with `music: {"path", "volume", "fade_in_s", "fade_out_s"}` (defaults `0.3`, `2`, `3`). These map directly onto the balance matrix above:
```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/film -H 'Content-Type: application/json' \
  -d '{"orientation": "HORIZONTAL", "sfx_volume": 0.25, "narration_volume": 1.4, "music": {"path": "/abs/path/score.mp3", "volume": 0.4, "fade_in_s": 2, "fade_out_s": 3}}'
```
Narration comes from `POST /videos/<VID>/narrate`; music is a file you supply, passed to the film as `music.path` (an absolute path).

### Manual static mix (optional):
For a single clip outside the film endpoint, mix by hand:

```bash
# Mix Voice (input 1) with Ambient (input 0) applying cinema balance:
ffmpeg -y -i scene_video.mp4 -i scene_tts.wav \
  -filter_complex "[0:a]volume=0.25[bg];[1:a]volume=1.40[fg];[bg][fg]amix=inputs=2:duration=first:dropout_transition=2[aout]" \
  -map 0:v -map "[aout]" -c:v copy -c:a aac -b:a 192k output_mixed.mp4
```

---

## 4. Sub-Bass Drone Synthesis (Suspense & Chapter Bumpers)

Frequencies between **40Hz and 60Hz** bypass the auditory ear canal and vibrate directly in the chest cavity, creating visceral tension:

1. **Dramatic Triggers:**
   - Pre-ambush stillness, ticking clocks, impending royal betrayals.
   - Chapter interstitial bumpers (creating solemn, ancient reverence).
2. **FFmpeg Procedural Sub-Bass Rumble Generation (manual, optional; Scenewright has no drone endpoint):**
   ```bash
   # Synthesize 3.5s of Brown Noise filtered at 48Hz for cinematic bumper transition:
   ffmpeg -f lavfi -i "anoisesrc=c=brown:r=48000:a=0.3,lowpass=f=75,volume=0.6" -t 3.5 -c:a aac drone.m4a
   ```

---

## 5. Broadcast & YouTube Mastering (EBU R128 Loudness)

Before final distribution on YouTube (Shorts or Long-form) or streaming platforms, the master audio must comply with international broadcast loudness standards:
- **Integrated Loudness Target:** `-14.0 LUFS` (±1 LUFS) for YouTube (prevents YouTube's automated loudness penalty compressor from squashing dynamics).
- **True Peak Ceiling:** `-1.0 dBTP` (prevents digital clipping and inter-sample distortion on mobile DACs).
- **Loudness Range (LRA):** `7.0 to 10.0 LU` (maintains cinematic dynamic range between whispers and explosions).

### Mastering Command via FFmpeg (manual, optional):
The film endpoint does not loudness-normalize. Run this on the finished film before uploading it:
```bash
ffmpeg -i input_master.mp4 \
  -af "loudnorm=I=-14:LRA=7:TP=-1.0" \
  -c:v copy -c:a aac -b:a 256k final_master_mastered.mp4
```

---

## 6. Procedural Foley & SFX Layering

When scene actions feature intense physical beats (blade combat, heavy strikes, detonations, underground tremors), the sound must carry the weight.

Not available in Scenewright: automated keyword-driven SFX layering (no endpoint mixes in sample libraries). Do it in two places instead:

1. **In the prompt (preferred):** write the effect into the scene's `video_prompt` with an `SFX:` label so Veo generates it in sync (see `/sw-camera-guide`), then raise `sfx_volume` on the film for action-heavy videos.
2. **By hand (manual, optional):** overlay a studio sample onto the scene clip with ffmpeg before building the film.

### SFX Categories & Prompt Triggers:
- **`metal_clash`** (Keywords: `knife`, `blade`, `sword`, `dao`, `kiếm`, `chém`, `steel`): Metallic blade impact with high-frequency shimmer.
- **`heavy_impact`** (Keywords: `strike`, `slam`, `punch`, `đấm`, `va chạm`, `ngã gục`): Low-end punch with 65Hz transient thud.
- **`explosion_blast`** (Keywords: `explosion`, `blast`, `nổ`, `bomb`, `shockwave`, `lựu đạn`): Deep detonation rumble with brown noise decay.
- **`underground_drone`** (Keywords: `tầng hầm`, `b3`, `cống ngầm`, `underground`, `tunnel`): 45Hz subterranean room tone.
- **`alarm_siren`** (Keywords: `báo động`, `siren`, `alarm`, `klaxon`, `còi báo`): Modulated tactical warning siren.
- **`heartbeat_tension`** (Keywords: `tim đập`, `tension`, `gasping`, `thở dốc`, `hồi hộp`): 60 BPM physiological heartbeat pulse.

### Manual Layering Command:
```bash
# Overlay a sample (input 1) at 0.6 starting 3s into the clip, keeping the clip's own audio
ffmpeg -y -i scene.mp4 -i metal_clash.wav \
  -filter_complex "[1:a]adelay=3000|3000,volume=0.6[sfx];[0:a][sfx]amix=inputs=2:duration=first:normalize=0[aout]" \
  -map 0:v -map "[aout]" -c:v copy -c:a aac -b:a 192k scene_with_sfx.mp4
```
*(Keep your studio WAV samples in a folder per category, e.g. `sfx/<category>/`.)* Replacing a scene's clip by hand means the film uses whatever file the scene's local `*_video_url` points to; keep a copy of the original.
