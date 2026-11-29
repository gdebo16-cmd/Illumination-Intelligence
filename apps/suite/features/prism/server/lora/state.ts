// features/prism/server/lora/state.ts — everything the LoRA Maker page shows about one project, in one object.

import { findLoraBase } from '../../config/lora-bases.ts';
import { RECOMMENDED_MAX_IMAGES, MAX_IMAGES, MIN_TRAIN_IMAGES, getProject, listImages, type LoraImage, type LoraProject } from './projects.ts';
import { captionerReady, gpuStatus, jobView, localFiles, ollamaReady, type GpuStatus, type JobView, type LocalFiles } from './jobs.ts';
import { buildTrainYaml, clampSettings, type TrainSettings } from './yaml.ts';

export interface ProjectState {
  project: LoraProject;
  images: LoraImage[];
  job: JobView;
  gpu: GpuStatus;
  files: LocalFiles;
  /** AI Toolkit's Qwen3-VL captioner has its model files here. */
  captionerReady: boolean;
  /** Ollama is running with the vision model that writes captions by default. */
  ollamaReady: boolean;
  /** The settings the next training would use. */
  settings: TrainSettings;
  /** The AI Toolkit settings file for them (shown on the page; written when training starts). */
  yaml: string | null;
  limits: { min: number; recommendedMax: number; max: number };
  /** Plain words about why Train can't be pressed yet, or null. */
  trainBlocked: string | null;
}

export async function projectState(id: string): Promise<ProjectState | null> {
  const project = getProject(id);
  if (!project) return null;
  const images = listImages(id);
  const job = jobView(id);
  const settings = clampSettings(project.base, { rank: project.rank, steps: project.steps });
  const uncaptioned = images.filter((i) => !i.caption).length;
  const base = findLoraBase(project.base);
  const trainBlocked =
    job.state?.status === 'running'
      ? 'A job is running for this project.'
      : !base?.enabled
        ? 'This base model isn’t available.'
        : images.length < MIN_TRAIN_IMAGES
          ? `Upload at least ${MIN_TRAIN_IMAGES} pictures (you have ${images.length}).`
          : uncaptioned
            ? `${uncaptioned} picture${uncaptioned === 1 ? ' has' : 's have'} no caption yet.`
            : null;
  return {
    project,
    images,
    job,
    gpu: await gpuStatus(),
    files: localFiles(project.base),
    captionerReady: captionerReady(),
    ollamaReady: await ollamaReady(),
    settings,
    yaml: images.length ? buildTrainYaml(project, settings) : null,
    limits: { min: MIN_TRAIN_IMAGES, recommendedMax: RECOMMENDED_MAX_IMAGES, max: MAX_IMAGES },
    trainBlocked,
  };
}