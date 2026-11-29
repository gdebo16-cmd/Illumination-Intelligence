import LookMaker from '@/features/halo/components/LookMaker';
import FlickerLookHost from '@/features/umbra/components/FlickerLookHost';

// /umbra/looks/new: make a Flicker's look, on either side of Umbra. The maker is Halo's Flicker
// template; Umbra is its host, which saves the look and carries on to the Flicker form.
export default function NewLookPage() {
  return (
    <FlickerLookHost>
      <LookMaker />
    </FlickerLookHost>
  );
}
