# Music update — December 2026 / อัปเดตเพลง ธันวาคม 2026

[ภาษาไทย](#ภาษาไทย) · Updated 7 December 2026

This guide takes precedence over older statements in [RANDOM-MUSIC.md](RANDOM-MUSIC.md),
[PLAYLIST-AND-QUEUE.md](PLAYLIST-AND-QUEUE.md) and [MONGODB-FAILOVER.md](MONGODB-FAILOVER.md)
where they differ.

## English

### Song-focused search for `/play <name>`

A typed name is treated as a request to hear a song. The bot reads eight YouTube results and
scores each one:

| Raises the score                                                                        | Lowers the score                                                                                 |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 1–10 minute duration                                                                    | over 15 minutes, under 30 seconds, live                                                          |
| `เพลง`, `official`, `MV`, `audio`, `lyrics`, `OST`, `feat.`, karaoke words in the title | history/documentary/news/review/how-to words (`ประวัติ`, `สารคดี`, `EP.1`, `podcast`, `reaction` …) |
| a `- Topic` or `VEVO` channel                                                           | compilations (`รวมเพลง`, `non-stop`, `full album`)                                               |

YouTube's own order breaks ties. Words the user typed are never penalised, so asking for
`ประวัติ …` is still respected. If no result looks like a song, or YouTube returns nothing,
the bot searches once more with `เพลง` appended and chooses across both sets. Direct links
always play exactly what was linked. Example: `เจงกิสข่าน` used to open a 16-minute history
video; it now opens the song.

### Queue order while random is on

Songs people add always play before random picks. A random pick that could not be preloaded,
or one that was still being searched when someone queued a song, used to be inserted into the
queue itself, so later requests waited behind it. Random picks now wait in a separate slot and
play only after the queue is empty.

### Autoplay (like YouTube)

A new random mode, **Autoplay**, keeps playing songs similar to the one playing now. It reads
the YouTube Mix (`list=RD<video id>`) of the last song a person requested and plays through it,
picking among the three closest unplayed entries and avoiding the same artist three times
running. When that Mix is used up it follows the song playing at that moment, so the style
drifts slowly, as on YouTube. Queuing a new song re-anchors Autoplay to that song.

- Panel: **Random → ✨ Autoplay: more like this song** (a button, because the genre dropdown is
  already at Discord's 25-option limit).
- Command: `/randommusic genre:Autoplay`.
- With nothing to follow yet (or on a SoundCloud-only host) it uses Mixed genres for that pick.
- Mix lists are cached for 30 minutes per session; after the first pick, further picks are
  usually instant.

### Playback survives step-downs and restarts

- **Lease step-down** (MongoDB/network stall, see [MONGODB-FAILOVER.md](MONGODB-FAILOVER.md)):
  before leaving Discord the bot records each guild's voice channel, current song and position,
  queue, random/Autoplay and loop state, radio and pause state. On the next login (within ten
  minutes) it rejoins the same channel and continues the song about two seconds before where it
  stopped. It does not rejoin an empty channel.
- **Service restart** (deploy, reboot): the same snapshot is written to
  `DATA_DIR/resume.json` on shutdown and restored if the bot is back within three minutes.
- Resume is per process/host; a takeover by the other node does not carry playback.
- Mid-song start uses ffmpeg `atrim`, so it works on streamed (non-seekable) input.

### Reliability fixes

- Discord login now times out after 30 seconds. Previously a login interrupted by a step-down
  could hang forever and keep the bot offline while the process looked healthy (observed for
  two and a half days in November 2026).
- `/calendar connect` and `/calendar view` descriptions are translated in English mode.
- Lease renewal no longer queues behind other MongoDB calls. Atlas replies regularly took
  500–900 ms, and the old tick ran heartbeat → control read → lease renewal → settings refresh
  one after another, so two slow replies pushed the renewal past the 3.5 s step-down margin
  (about three step-downs an hour, even after the Ethernet link was fixed). The owner now
  renews first in each tick, runs the heartbeat and reads in parallel, and no longer waits for
  the settings refresh. Failover timing is unchanged. Measured: 0 step-downs in the first hour,
  against 63 in the previous 23 hours.
- A tick that comes due while the previous one is still running now runs right after it
  instead of being skipped, and the local safety deadline moved from 6 s to 9 s (still 3 s
  inside the 12 s server lease, so fencing and the 12 s failover are unchanged). Step-down now
  needs MongoDB to stall for about 6.5 s instead of 3.5 s.
- Ticks slower than 1.5 s, step-downs and event-loop stalls over 500 ms are logged with a
  per-stage breakdown (`[cluster] slow renewal tick`, `[cluster] diag`, `[loop]`).

### Tests

`node --test tests/*.test.js` passes in full (67 tests). Harnesses that copy source into a VM
now provide `invalidateMusicRequests` and `process.env`; the language test resolves `src/`
correctly and imports the calendar summary from `integrations/calendar/legacy/`.

## ภาษาไทย

### `/play ชื่อเพลง` หาเพลงแทนคลิปอื่น

บอทอ่านผลค้นหา YouTube 8 รายการ แล้วให้คะแนนว่ารายการไหนเป็นเพลง

- **ได้คะแนน:** ความยาว 1–10 นาที, ชื่อมีคำว่า เพลง / official / MV / audio / lyrics / OST, ช่อง `- Topic` หรือ VEVO
- **โดนหักคะแนน:** ยาวเกิน 15 นาที, สั้นกว่า 30 วินาที, ไลฟ์, ชื่อมีคำอย่าง ประวัติ / สารคดี / ข่าว / รีวิว / EP. / podcast / reaction, คลิปรวมเพลง

ถ้าคะแนนเท่ากัน ใช้ลำดับของ YouTube ตัดสิน คำที่ผู้ใช้พิมพ์เองจะไม่ถูกหักคะแนน ถ้าไม่เจออะไรที่ดูเป็นเพลงเลย หรือ YouTube ไม่ส่งผลมา บอทจะค้นอีกครั้งโดยเติมคำว่า "เพลง" ส่วนลิงก์ตรงจะเปิดตามลิงก์เสมอ

ตัวอย่าง: `เจงกิสข่าน` เดิมเปิดคลิปประวัติยาว 16 นาที ตอนนี้เปิดเพลงแล้ว

### ลำดับคิวตอนเปิดสุ่ม

เพลงที่คนเพิ่มเข้าคิวจะเล่นก่อนเพลงสุ่มเสมอ เดิมเพลงสุ่มบางเพลงถูกใส่เข้าไปในคิว ทำให้เพลงที่เพิ่มทีหลังต้องรอต่อท้ายมัน ตอนนี้เพลงสุ่มรออยู่ในช่องแยก และจะเล่นก็ต่อเมื่อคิวว่างแล้ว

### Autoplay (เหมือน YouTube)

โหมดสุ่มแบบใหม่ เล่นเพลงแนวเดียวกับเพลงที่เปิดอยู่ต่อไปเรื่อย ๆ

- ดึงเพลงจาก YouTube Mix ของเพลงล่าสุดที่คนสั่งเปิด และเลือกจาก 3 เพลงที่ใกล้เคียงที่สุดที่ยังไม่ได้เล่น
- พอเพลงใน Mix นั้นหมด จะไปตามเพลงที่กำลังเล่นแทน แนวเลยค่อย ๆ เปลี่ยนเหมือน YouTube
- ถ้าเพิ่มเพลงใหม่ Autoplay จะเปลี่ยนมาตามแนวของเพลงนั้น
- เปิดได้จากแผงเพลง: **สุ่ม → ✨ Autoplay แนวเดียวกับเพลงที่เปิด** หรือ `/randommusic genre:Autoplay`
- ถ้ายังไม่มีเพลงให้ตาม (หรือเครื่องที่เล่นได้แค่ SoundCloud) จะเปิดแบบคละแนวไปก่อน

### เพลงไม่หายตอนบอทหลุดหรือ restart

- **บอทหลุดเพราะ MongoDB หรือเน็ตช้า:** ก่อนออกจาก Discord บอทจะจำห้องเสียง, เพลง, วินาทีที่เล่นถึง, คิว, โหมดสุ่ม/Autoplay, Loop, วิทยุ และสถานะหยุดเพลงไว้ ถ้ากลับมาภายใน 10 นาที จะเข้าห้องเดิมแล้วเล่นต่อ (ย้อนไปประมาณ 2 วินาที) แต่จะไม่กลับเข้าห้องที่ไม่มีคนแล้ว
- **restart บริการ (deploy หรือรีบูต):** บอทเขียนข้อมูลเดียวกันลง `DATA_DIR/resume.json` และเล่นต่อถ้ากลับมาภายใน 3 นาที
- ถ้าอีกเครื่องรับงานแทน จะไม่เล่นต่อ เพราะข้อมูลอยู่บนเครื่องเดิม

### ความเสถียร

- การ login Discord ตัดที่ 30 วินาที เดิม login ที่ค้างอาจทำให้บอทออฟไลน์ทั้งที่โปรเซสยังรันอยู่ (เคยเกิดนาน 2 วันครึ่งในเดือนพฤศจิกายน 2026)
- คำอธิบายคำสั่ง `/calendar connect` และ `/calendar view` แปลเป็นภาษาอังกฤษแล้ว เมื่อตั้งบอทเป็นภาษาอังกฤษ
- บอทไม่หลุดจาก Discord บ่อยอีกแล้ว เดิม MongoDB ตอบช้าเป็นช่วง ๆ (500–900 ms) และการต่ออายุสิทธิ์ทำงานเป็นขั้นสุดท้าย ต่อจากคำสั่งอื่นอีก 3 ขั้น ถ้ามีสองขั้นช้าพร้อมกัน ก็ต่ออายุไม่ทันเส้นตาย บอทเลยหลุดประมาณชั่วโมงละ 3 ครั้ง (ยังหลุดอยู่แม้แก้สายแลนแล้ว) ตอนนี้ต่ออายุสิทธิ์เป็นอย่างแรกของทุกรอบ ส่วนคำสั่งอื่นทำพร้อมกัน วัดชั่วโมงแรกหลังแก้หลุด 0 ครั้ง จากเดิม 63 ครั้งใน 23 ชั่วโมงก่อนหน้า เวลาสลับไปเครื่องสำรองยังเท่าเดิม
- รอบที่ถึงเวลาตอนรอบก่อนยังไม่เสร็จ จะทำต่อทันทีแทนการข้าม และขยายเส้นตายในเครื่องจาก 6 เป็น 9 วินาที (ยังน้อยกว่าอายุสิทธิ์บนเซิร์ฟเวอร์ 12 วินาทีอยู่ 3 วินาที จึงยังปลอดภัยและเวลาสลับเครื่องเท่าเดิม) ตอนนี้ MongoDB ต้องค้างนานราว 6.5 วินาทีบอทถึงจะหลุด

### เทส

`node --test tests/*.test.js` ผ่านครบทั้ง 67 เทส
