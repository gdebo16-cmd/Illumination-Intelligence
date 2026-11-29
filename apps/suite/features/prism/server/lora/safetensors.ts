// features/prism/server/lora/safetensors.ts — is a trained LoRA dead?
//
// A LoRA is pairs of small matrices, "A" and "B". B starts out all zeros and training should move
// it. AI Toolkit has a reported bug (issue #1054) where, with some memory-saving settings, B
// stays all zeros: the file loads fine but does nothing. So after training we read every B
// tensor straight from the file and look for a single non-zero byte (an all-zero float is all
// zero bytes in every format).

import fs from 'node:fs';

export interface LoraCheck {
  /** How many "B" tensors the file has. */
  bTensors: number;
  /** How many of them are all zeros. */
  zeroTensors: number;
  /** True when there are B tensors and every one is zero. */
  dead: boolean;
}

interface Entry {
  dtype: string;
  shape: number[];
  data_offsets: [number, number];
}

export function checkLora(file: string): LoraCheck {
  const fd = fs.openSync(file, 'r');
  try {
    const lenBuf = Buffer.alloc(8);
    fs.readSync(fd, lenBuf, 0, 8, 0);
    const headerLen = Number(lenBuf.readBigUInt64LE(0));
    if (headerLen <= 0 || headerLen > 100 * 1024 * 1024) throw new Error('That doesn’t look like a .safetensors file.');
    const headerBuf = Buffer.alloc(headerLen);
    fs.readSync(fd, headerBuf, 0, headerLen, 8);
    const header = JSON.parse(headerBuf.toString('utf8')) as Record<string, Entry>;
    const dataStart = 8 + headerLen;

    let bTensors = 0;
    let zeroTensors = 0;
    const chunk = Buffer.alloc(1024 * 1024);
    for (const [name, entry] of Object.entries(header)) {
      if (name === '__metadata__' || !/lora_B|lora_up/.test(name)) continue;
      bTensors++;
      const [start, end] = entry.data_offsets;
      let nonZero = false;
      for (let pos = start; pos < end && !nonZero; pos += chunk.length) {
        const want = Math.min(chunk.length, end - pos);
        fs.readSync(fd, chunk, 0, want, dataStart + pos);
        for (let i = 0; i < want; i++) {
          if (chunk[i] !== 0) {
            nonZero = true;
            break;
          }
        }
      }
      if (!nonZero) zeroTensors++;
    }
    return { bTensors, zeroTensors, dead: bTensors > 0 && zeroTensors === bTensors };
  } finally {
    fs.closeSync(fd);
  }
}