import type { IProductAdapter } from '@/lib/adapters/types';
import type { Product } from '@/types/index';
import { selectNewExperimentProducts } from './projection';

/**
 * Publish new analysis projections without ever overwriting an existing ID.
 * The adapter's authoritative read is essential: search() may be a fallback.
 */
export async function persistExperimentProducts(adapter: IProductAdapter, incoming: Product[], confirmed: Product[]): Promise<Product[]> {
  const requested = structuredClone(incoming);
  const authoritative = adapter.readAuthoritative ? await adapter.readAuthoritative() : confirmed;
  const toCreate = selectNewExperimentProducts(requested, authoritative);
  if (!toCreate.length) return [];

  // IndexedDB add() rejects concurrent creation of the same ID atomically.
  // Remote adapters must implement create semantics; they offer no implied
  // multi-request rollback, so any failure remains a failure for the caller.
  const created = await adapter.batchCreate(structuredClone(toCreate));
  const expectedIds = new Set(toCreate.map(product => product.id));
  if (!Array.isArray(created) || created.length !== toCreate.length
      || new Set(created.map(product => product.id)).size !== created.length
      || created.some(product => !expectedIds.has(product.id))) {
    throw new Error('EXPERIMENT_CREATE_RESULT_MISMATCH');
  }
  // Equality includes raw declarations, quantities, provenance and governance.
  // Only persistence timestamps may differ. A response that drops scientific
  // metadata cannot be reported as a successfully published projection.
  if (selectNewExperimentProducts(toCreate, created).length !== 0) {
    throw new Error('EXPERIMENT_CREATE_RESULT_MISMATCH');
  }
  return created;
}
