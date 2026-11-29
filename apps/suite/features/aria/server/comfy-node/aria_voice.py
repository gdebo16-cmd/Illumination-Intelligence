# aria_voice.py - a small ComfyUI add-on for Aria (Lumen): sing a song with the sound of a recorded voice.
#
# ComfyUI's own "Set Reference Audio" box makes a COVER of the recording: when it is used, ComfyUI
# throws away the song's plan (the "audio codes" the language model wrote from the style and lyrics)
# and has the model follow the recording's tune instead (see extra_conds for ACE-Step 1.5 in
# comfy/model_base.py: it sets is_covers and stops passing the audio codes).
#
# The song model takes two separate things: the plan of the song (audio codes), and a "reference"
# sound whose only job is to say what the voice and instruments sound like. Without a recording,
# the reference is 30 seconds of silence. This box leaves everything as it is for a normal song and
# swaps only that silence for the recording, so the song is still written from the style and the
# lyrics, and the recording only colours the voice.
#
# The reference is 750 frames long (30 seconds; the model counts 25 frames a second). A shorter
# recording is repeated until it fills that; a longer one is cut.
#
# This file is kept in the Lumen repo (apps/suite/features/aria/server/comfy-node/) and copied into
# each ComfyUI's custom_nodes folder. ComfyUI has to be restarted after it is copied or changed.

import torch

REFERENCE_FRAMES = 750


class AriaVoiceTimbre:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "model": ("MODEL",),
                "voice": ("LATENT", {"tooltip": "The recording, turned into the model's own form with VAE Encode Audio."}),
            }
        }

    RETURN_TYPES = ("MODEL",)
    FUNCTION = "patch"
    CATEGORY = "Aria"
    DESCRIPTION = "ACE-Step 1.5: sing with the sound of a recorded voice, without copying the recording's tune."

    def patch(self, model, voice):
        samples = voice["samples"]  # [1, 64, frames]
        if samples.ndim != 3 or samples.shape[1] != 64:
            raise ValueError("Aria voice: this is not an ACE-Step 1.5 audio latent.")
        if samples.shape[2] < 1:
            raise ValueError("Aria voice: the recording is empty.")
        # Repeat the recording until it fills the reference, then cut it to exactly that length.
        repeats = -(-REFERENCE_FRAMES // samples.shape[2])
        timbre = samples[:1].repeat(1, 1, repeats)[:, :, :REFERENCE_FRAMES].clone()

        patched = model.clone()
        earlier = patched.model_options.get("model_function_wrapper")

        def wrapper(apply_model, args):
            c = args["c"]
            reference = c.get("refer_audio")
            # Only when the song has its plan (audio codes). Without one the model uses the reference
            # as the song itself, and swapping it in would turn the recording into the song.
            if reference is not None and c.get("audio_codes") is not None:
                voice_part = timbre.to(device=reference.device, dtype=reference.dtype).expand(reference.shape[0], -1, -1)
                # A song longer than 30 seconds has a longer reference: the rest stays silence, as ComfyUI made it.
                rest = reference[:, :, REFERENCE_FRAMES:]
                c = dict(c)
                c["refer_audio"] = torch.cat([voice_part, rest], dim=2) if rest.shape[2] > 0 else voice_part
                args = dict(args)
                args["c"] = c
            if earlier is not None:
                return earlier(apply_model, args)
            return apply_model(args["input"], args["timestep"], **args["c"])

        patched.set_model_unet_function_wrapper(wrapper)
        return (patched,)


NODE_CLASS_MAPPINGS = {"AriaVoiceTimbre": AriaVoiceTimbre}
NODE_DISPLAY_NAME_MAPPINGS = {"AriaVoiceTimbre": "Aria: Sing With This Voice"}
