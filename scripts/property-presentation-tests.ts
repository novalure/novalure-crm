import assert from "node:assert/strict";
import test from "node:test";
import { propertyPresentationLabel } from "../src/lib/property-presentation";

test("the media gallery displays localized labels for existing asset and publication codes", () => {
  assert.equal(propertyPresentationLabel("cover", "de"), "Titelbild");
  assert.equal(propertyPresentationLabel("floorplan", "en"), "Floor plan");
  assert.equal(propertyPresentationLabel("private", "de"), "Privat");
  assert.equal(propertyPresentationLabel("published", "en"), "Published");
  assert.equal(propertyPresentationLabel("future-media-code", "de"), "future-media-code");
});
