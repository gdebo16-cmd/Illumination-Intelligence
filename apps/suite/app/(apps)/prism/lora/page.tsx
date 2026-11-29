import type { Metadata } from 'next';
import LoraMaker from '../../../../features/prism/components/lora/LoraMaker';

export const metadata: Metadata = { title: 'LoRA Maker · Prism' };

// Prism's LoRA Maker: teach Quicksketch or Qwen a look from 15 to 40 pictures. Prism's studio has no
// tabs, so this is its own page, linked from the bottom of Prism's side panel (Studio).
export default function LoraMakerPage() {
  return <LoraMaker />;
}