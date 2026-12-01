/**
 * Motion variants: one short prompt each. The A/B test compares these against the plain still.
 *
 * mischief needs a prompt on every clip. On a padded 16:9 frame, keep the product whole and the
 * camera close to steady: a wide orbit or a fast move shows the padding at the sides.
 * The default set is 3 variants: ten variants split traffic eleven ways (with the still), and
 * most product pages never collect enough clicks to call a winner among that many.
 */

export interface MotionVariant {
  id: string;
  label: string;
  prompt: string;
}

export const VARIANTS: MotionVariant[] = [
  { id: "push-in", label: "Slow push in", prompt: "Slow cinematic push in toward the product, soft light shifting across its surface, the product stays centred and whole" },
  { id: "turntable", label: "Turntable", prompt: "The product turns slowly in place on its spot, soft light sliding across it, steady locked-off camera, the background stays still" },
  { id: "light-sweep", label: "Light sweep", prompt: "A bright sweep of light glides across the product from left to right, a subtle sheen on its surface, camera perfectly still" },
  { id: "orbit", label: "Slow orbit", prompt: "The camera orbits a few degrees around the product, slow and smooth, the product stays centred and whole" },
  { id: "float", label: "Float", prompt: "The product lifts a few centimetres and floats gently, drifting and settling, its soft shadow breathing below it, steady camera" },
  { id: "breeze", label: "Fabric breeze", prompt: "A gentle breeze moves the soft fabric and fibres of the product, small natural ripples, steady camera" },
  { id: "tilt-up", label: "Tilt up", prompt: "Slow camera tilt up from the base of the product to its top, smooth and steady, the product stays whole" },
  { id: "glint", label: "Glint", prompt: "A small bright glint travels along the product's edges, the light in the room breathes softly, camera still" },
  { id: "dolly-left", label: "Dolly left", prompt: "The camera slides slowly to the left at product height, gentle parallax, the product stays centred and whole" },
  { id: "settle", label: "Settle", prompt: "The product gives a tiny playful wobble and settles into place, steady locked-off camera, nothing else moves" },
];

export const DEFAULT_VARIANTS = ["push-in", "turntable", "light-sweep"];
export const MAX_VARIANTS = 10;

/** Looks up variant ids, keeping order. Throws on an unknown id or a repeat. */
export function pickVariants(ids: string[]): MotionVariant[] {
  if (ids.length === 0) throw new Error("Pick at least one motion variant.");
  if (ids.length > MAX_VARIANTS) throw new Error(`At most ${MAX_VARIANTS} variants per product.`);
  const seen = new Set<string>();
  return ids.map((id) => {
    const v = VARIANTS.find((x) => x.id === id);
    if (!v) throw new Error(`Unknown variant "${id}". Choose from: ${VARIANTS.map((x) => x.id).join(", ")}.`);
    if (seen.has(id)) throw new Error(`Variant "${id}" is listed twice.`);
    seen.add(id);
    return v;
  });
}
