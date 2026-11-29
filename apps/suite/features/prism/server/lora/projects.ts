// features/prism/server/lora/projects.ts — LoRA projects on disk.
//
//   <LORA_ROOT>\<id>\project.json   name, trigger word, base model, settings
//   <LORA_ROOT>\<id>\images\        the example pictures, each with a caption file next to it
//                                   (photo.png + photo.txt), which is what AI Toolkit reads
//   <LORA_ROOT>\<id>\job.json       the caption or training job (features/prism/server/lora/jobs.ts)
//   <LORA_ROOT>\<id>\job.log        what that job printed
//   <LORA_ROOT>\<id>\train.yaml, caption.yaml, output\

import fs from 'node:fs';
import path from 'node:path';
import { LORA_ROOT } from './paths.ts';
import { findLoraBase, type LoraBaseId } from '../../config/lora-bases.ts';

export const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];
export const MIN_TRAIN_IMAGES = 15;
export const RECOMMENDED_MAX_IMAGES = 40;
export const MAX_IMAGES = 60;
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_CAPTION = 2000;

export interface LoraProject {
  id: string;
  name: string;
  /** The words that switch the LoRA on in a prompt. */
  trigger: string;
  base: LoraBaseId;
  createdAt: string;
  /** Last training settings used (the page starts from these). */
  rank?: number;
  steps?: number;
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const isProjectId = (id: unknown): id is string => typeof id === 'string' && ID_RE.test(id);
export const projectDir = (id: string) => path.join(LORA_ROOT, id);
export const imagesDir = (id: string) => path.join(projectDir(id), 'images');

const slugify = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

export const getProject = (id: unknown): LoraProject | null =>
  isProjectId(id) ? readJson<LoraProject>(path.join(projectDir(id), 'project.json')) : null;

export function saveProject(project: LoraProject): void {
  writeJson(path.join(projectDir(project.id), 'project.json'), project);
}

export function listProjects(): LoraProject[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(LORA_ROOT);
  } catch {
    return [];
  }
  return names
    .map((n) => getProject(n))
    .filter((p): p is LoraProject => p !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function createProject(input: { name: unknown; trigger: unknown; base: unknown }): LoraProject {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const trigger = typeof input.trigger === 'string' ? input.trigger.trim() : '';
  if (!name || name.length > 60) throw new Error('Give the LoRA a name (up to 60 characters).');
  if (!trigger || trigger.length > 60 || !/^\w[\w -]*$/.test(trigger)) {
    throw new Error('The trigger word can use letters, numbers, spaces, - and _ (up to 60 characters).');
  }
  const base = findLoraBase(input.base);
  if (!base) throw new Error('Pick a base model.');
  if (!base.enabled) throw new Error(`${base.name} isn’t available yet: ${base.note}`);
  const id = slugify(name);
  if (!id) throw new Error('The name needs at least one letter or number.');
  if (fs.existsSync(projectDir(id))) throw new Error(`A folder called “${id}” already exists. Pick another name.`);
  const project: LoraProject = { id, name, trigger, base: base.id, createdAt: new Date().toISOString() };
  fs.mkdirSync(imagesDir(id), { recursive: true });
  saveProject(project);
  return project;
}

// ---------------------------------------------------------------------------- pictures

const NAME_RE = /^[\w][\w .()-]{0,120}$/;
const stemOf = (file: string) => file.slice(0, file.length - path.extname(file).length);
const captionFile = (id: string, image: string) => path.join(imagesDir(id), `${stemOf(image)}.txt`);

/** A picture's file name, if it's one we'd have saved (no folders, no odd characters, an image type). */
export function safeImageName(name: unknown): string | null {
  if (typeof name !== 'string' || !NAME_RE.test(name) || name.includes('..')) return null;
  return IMAGE_EXTS.includes(path.extname(name).toLowerCase()) ? name : null;
}

export interface LoraImage {
  name: string;
  caption: string;
}

export function listImages(id: string): LoraImage[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(imagesDir(id));
  } catch {
    return [];
  }
  return files
    .filter((f) => safeImageName(f))
    .sort()
    .map((name) => {
      let caption = '';
      try {
        caption = fs.readFileSync(captionFile(id, name), 'utf8').trim();
      } catch {
        // no caption yet
      }
      return { name, caption };
    });
}

export const imagePath = (id: string, name: string) => path.join(imagesDir(id), name);

/** Save an uploaded picture under a safe, unused name. Returns the name. */
export function saveImage(id: string, originalName: string, data: Buffer): string {
  const ext = path.extname(originalName).toLowerCase();
  if (!IMAGE_EXTS.includes(ext)) throw new Error(`${originalName}: only .jpg, .png and .webp pictures work.`);
  if (data.length > MAX_IMAGE_BYTES) throw new Error(`${originalName} is bigger than 25 MB.`);
  const base = path.basename(originalName, path.extname(originalName)).replace(/[^\w.-]+/g, '-').replace(/^[-.]+/, '').slice(0, 60) || 'picture';
  let name = `${base}${ext}`;
  for (let n = 2; fs.existsSync(imagePath(id, name)); n++) name = `${base}-${n}${ext}`;
  fs.writeFileSync(imagePath(id, name), data);
  return name;
}

export function saveCaption(id: string, image: string, text: string): void {
  const name = safeImageName(image);
  if (!name || !fs.existsSync(imagePath(id, name))) throw new Error('That picture isn’t in this project.');
  fs.writeFileSync(captionFile(id, name), text.replace(/\s+/g, ' ').trim().slice(0, MAX_CAPTION));
}