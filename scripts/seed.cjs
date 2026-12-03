'use strict';

const crypto = require('node:crypto');
const { createDatabase, DEFAULT_DATABASE_PATH } = require('../server/database.cjs');
const { normalizeSchedule } = require('../server/schedule-normalization.cjs');
const { dateAtInstant, parseDate } = require('../server/dates.cjs');

const SEED_CHANNELS = [
  {
    id: 'blender', number: 101, name: 'Seleção Blender', category: 'Animação', mark: 'B', color: '#3464f4',
    description: 'Histórias feitas para a tela grande.',
    videos: [
      { videoId: 'aqz-KE-bpKQ', title: 'Big Buck Bunny', author: 'Blender Foundation', description: 'Um pequeno encontro. Uma grande aventura.', durationSeconds: 596 },
      { videoId: 'eRsGyueVLvQ', title: 'Sintel', author: 'Blender Foundation', description: 'Uma jornada pelo universo dos filmes abertos.', durationSeconds: 888 }
    ],
    repetitions: 116
  },
  {
    id: 'bunny', number: 102, name: 'Big Buck Bunny', category: 'Animação', mark: 'BB', color: '#21856e',
    description: 'Um pequeno encontro. Uma grande aventura.',
    videos: [{ videoId: 'aqz-KE-bpKQ', title: 'Big Buck Bunny', author: 'Blender Foundation', description: 'Um pequeno encontro. Uma grande aventura.', durationSeconds: 596 }],
    repetitions: 144
  },
  {
    id: 'sintel', number: 103, name: 'Sintel', category: 'Curtas', mark: 'S', color: '#a45c3b',
    description: 'Uma jornada pelo universo dos filmes abertos.',
    videos: [{ videoId: 'eRsGyueVLvQ', title: 'Sintel', author: 'Blender Foundation', description: 'Uma jornada pelo universo dos filmes abertos.', durationSeconds: 888 }],
    repetitions: 97
  }
];

function seedDatabase(db, { date, now = Date.now, channels = SEED_CHANNELS } = {}) {
  const seedDate = date || dateAtInstant(new Date(now()).toISOString());
  parseDate(seedDate);
  const createdAt = new Date(now()).toISOString();
  let createdSchedules = 0;
  let skippedSchedules = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    const addChannel = db.prepare(`INSERT OR IGNORE INTO channels
      (id, number, name, description, category, mark, color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const addVideo = db.prepare(`INSERT OR IGNORE INTO videos
      (id, title, author, description, duration_seconds, checked_at) VALUES (?, ?, ?, ?, ?, ?)`);
    const addSchedule = db.prepare(`INSERT INTO schedules
      (id, channel_id, date, base_duration_seconds, created_at, is_demo) VALUES (?, ?, ?, ?, ?, 1)`);
    const addItem = db.prepare(`INSERT INTO schedule_items
      (schedule_id, position, video_id, title, author, description, source_duration_seconds, start_second, end_second, is_repeat)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

    for (const channel of channels) {
      addChannel.run(channel.id, channel.number, channel.name, channel.description, channel.category, channel.mark, channel.color, createdAt);
      for (const video of channel.videos) {
        addVideo.run(video.videoId, video.title, video.author, video.description, video.durationSeconds, createdAt);
      }
      const existing = db.prepare('SELECT id FROM schedules WHERE channel_id = ? AND date = ?').get(channel.id, seedDate);
      if (existing) { skippedSchedules += 1; continue; }

      const playlist = Array.from({ length: channel.repetitions }, (_, index) => channel.videos[index % channel.videos.length]);
      const normalized = normalizeSchedule(playlist);
      const scheduleId = crypto.randomUUID();
      addSchedule.run(scheduleId, channel.id, seedDate, normalized.baseDurationSeconds, createdAt);
      for (const item of normalized.items) {
        addItem.run(scheduleId, item.position, item.videoId, item.title, item.author, item.description,
          item.sourceDurationSeconds, item.startSecond, item.endSecond, item.isRepeat ? 1 : 0);
      }
      createdSchedules += 1;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  return { date: seedDate, createdSchedules, skippedSchedules };
}

function cliDate(args) {
  const flag = args.find(value => value.startsWith('--date='));
  if (flag) return flag.slice('--date='.length);
  const index = args.indexOf('--date');
  return index >= 0 ? args[index + 1] : undefined;
}

if (require.main === module) {
  const db = createDatabase({ filename: process.env.SINTONIA_DATABASE_PATH || DEFAULT_DATABASE_PATH });
  try {
    const result = seedDatabase(db, { date: cliDate(process.argv.slice(2)) });
    console.log(`Seed ${result.date}: ${result.createdSchedules} grades demonstrativas criadas, ${result.skippedSchedules} já existentes preservadas.`);
  } catch (error) {
    console.error(`Falha no seed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

module.exports = { seedDatabase, SEED_CHANNELS };
