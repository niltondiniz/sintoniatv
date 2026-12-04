'use strict';

const BLOCK_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

function isEmbedBlocked(db, videoId, timestamp) {
  return Boolean(db.prepare('SELECT 1 FROM video_embed_blocks WHERE video_id = ? AND expires_at > ?')
    .get(videoId, timestamp));
}

function recordEmbedBlock(db, videoId, timestamp) {
  const result = db.prepare(`INSERT INTO video_embed_blocks (video_id, expires_at)
    SELECT ?, ? WHERE EXISTS (SELECT 1 FROM schedule_items WHERE video_id = ?)
    ON CONFLICT(video_id) DO UPDATE SET expires_at = excluded.expires_at
    WHERE video_embed_blocks.expires_at <= ?`).run(videoId, timestamp + BLOCK_DURATION_MS, videoId, timestamp);
  return result.changes > 0 || isEmbedBlocked(db, videoId, timestamp);
}

module.exports = { isEmbedBlocked, recordEmbedBlock };
