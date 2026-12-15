/**
 * Shared PCM Float32 encoding and prompt utilities for Pre-Interview Voice Verification.
 */

export function buildVoicePromptSentence(candidateName) {
  const clean = typeof candidateName === 'string' ? candidateName.trim() : '';
  if (clean) {
    return `Hello, my name is ${clean}. I am ready to begin the interview. I will answer the questions clearly and confidently.`;
  }
  return 'Hello, I am ready to begin the interview. I will answer the questions clearly and confidently.';
}

export function encodeFloat32PcmToBase64(floatSamples) {
  if (!floatSamples || floatSamples.length === 0) return '';
  const bytes = new Uint8Array(floatSamples.buffer, floatSamples.byteOffset, floatSamples.byteLength);
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function mergeFloat32Chunks(chunks) {
  let total = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    total += chunks[i].length;
  }
  const merged = new Float32Array(total);
  let offset = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    merged.set(chunks[i], offset);
    offset += chunks[i].length;
  }
  return merged;
}

export function computeAudioRms(samples) {
  if (!samples || samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    sum += v * v;
  }
  return Math.sqrt(sum / samples.length);
}
