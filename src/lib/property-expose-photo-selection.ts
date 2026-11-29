import { PROPERTY_EXPOSE_MAX_IMAGES, type PropertyExposeMediaChoice } from "./property-expose";

/** Keep the user's existing ordering and add remaining eligible photos up to the PDF limit. */
export function selectPropertyExposePhotos(
  media: PropertyExposeMediaChoice[],
  selected: string[],
  maximum = PROPERTY_EXPOSE_MAX_IMAGES,
): string[] {
  const photos = media.filter((item) => item.kind === "image");
  const available = new Set(photos.map((item) => item.id));
  return Array.from(new Set([...selected.filter((id) => available.has(id)), ...photos.map((item) => item.id)])).slice(0, maximum);
}
