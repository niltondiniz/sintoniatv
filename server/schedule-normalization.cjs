'use strict';

const MIN_BASE_DURATION_SECONDS = 85800;
const MAX_BASE_DURATION_SECONDS = 87000;
const DAY_SECONDS = 86400;

function normalizeSchedule(videos) {
  if (!Array.isArray(videos) || videos.length === 0) throw new RangeError('A lista de vídeos não pode estar vazia');

  const baseDurationSeconds = videos.reduce((total, video) => {
    const duration = video && video.durationSeconds;
    if (!Number.isSafeInteger(duration) || duration <= 0) {
      throw new RangeError('Cada vídeo deve ter duração inteira positiva');
    }
    return total + duration;
  }, 0);

  if (baseDurationSeconds < MIN_BASE_DURATION_SECONDS || baseDurationSeconds > MAX_BASE_DURATION_SECONDS) {
    throw new RangeError(`A duração base deve ficar entre ${MIN_BASE_DURATION_SECONDS} e ${MAX_BASE_DURATION_SECONDS} segundos`);
  }

  const items = [];
  let cursor = 0;
  for (let index = 0; index < videos.length && cursor < DAY_SECONDS; index += 1) {
    const video = videos[index];
    const endSecond = Math.min(cursor + video.durationSeconds, DAY_SECONDS);
    items.push(toItem(video, items.length, cursor, endSecond, false));
    cursor = endSecond;
  }

  const lastVideo = videos[videos.length - 1];
  while (cursor < DAY_SECONDS) {
    const endSecond = Math.min(cursor + lastVideo.durationSeconds, DAY_SECONDS);
    items.push(toItem(lastVideo, items.length, cursor, endSecond, true));
    cursor = endSecond;
  }

  return { baseDurationSeconds, items };
}

function toItem(video, position, startSecond, endSecond, isRepeat) {
  return {
    position,
    videoId: video.videoId,
    title: video.title || '',
    author: video.author || '',
    description: video.description || '',
    sourceDurationSeconds: video.durationSeconds,
    startSecond,
    endSecond,
    isRepeat
  };
}

module.exports = {
  normalizeSchedule,
  MIN_BASE_DURATION_SECONDS,
  MAX_BASE_DURATION_SECONDS,
  DAY_SECONDS
};
