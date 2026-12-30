import { createBoxGeometry } from '../../../src/geometry';
import { identityMatrix } from '../../../src/math';
import { createTriangleMesh } from '../../../src/triangleMesh';
import type { Bounds3 } from '../../../src/types';

// Preserve the exact coordinates in the precision and grazing-contact cases.
export function boxObstacle({ min, max }: Bounds3) {
  const box = createBoxGeometry();
  const positions = Float64Array.from(box.positions, (v, i) => (v < 0 ? min : max)[i % 3]);
  return createTriangleMesh({ positions, indices: box.indices }, identityMatrix());
}
