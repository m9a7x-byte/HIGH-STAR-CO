type AuditScalar = string | number | boolean | null | undefined;
type AuditNode = AuditScalar | AuditNode[] | { [key: string]: AuditNode };
type AuditRecord = { [key: string]: AuditNode };

export type AuditChange = { path: string[]; before: AuditScalar; after: AuditScalar };
type StructuredChanges = { rows: AuditChange[]; truncated: boolean };

const maxSnapshotLength = 400_000;
const maxDepth = 24;
const maxVisits = 12_000;
const maxCollectionSize = 2_000;

const isRecord = (node: unknown): node is AuditRecord =>
    node !== null && typeof node === 'object' && !Array.isArray(node);

const parseSnapshot = (text?: string) => {
    if (!text || !/^\s*[\[{]/.test(text)) return { snapshot: null, truncated: false };
    if (text.length > maxSnapshotLength) return { snapshot: null, truncated: true };
    try {
        const value: unknown = JSON.parse(text);
        return { snapshot: Array.isArray(value) || isRecord(value) ? value as AuditNode[] | AuditRecord : null, truncated: false };
    } catch {
        return { snapshot: null, truncated: false };
    }
};

const priority = ['total_amount', 'sub_total_amount', 'paid_amount', 'discount_value', 'production_status', 'payment_status',
    'items', 'quantityCartons', 'quantityMeters', 'unitPriceCarton', 'unitPriceMeter', 'totalPrice'];

const getRowId = (node: AuditNode) => {
    const id = isRecord(node) ? node.id : undefined;
    return typeof id === 'string' || typeof id === 'number' ? String(id) : undefined;
};

const uniqueRowIds = (rows: AuditNode[]) => {
    const counts = new Map<string, number>();
    for (const row of rows) {
        const id = getRowId(row);
        if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return [...counts].filter(([, count]) => count === 1).map(([id]) => id);
};

const byIdentity = (rows: AuditNode[], stableIds: Set<string>) => {
    const entries = new Map<string, { label: string; value: AuditNode }>();
    const occurrences = new Map<string, number>();
    rows.forEach((value, index) => {
        const record = isRecord(value) ? value : {};
        const product = (typeof record.productId === 'number' || typeof record.productId === 'string')
            && Number(record.productId) > 0 ? String(record.productId) : undefined;
        const code = record.productCode || record.code || record.productName || record.name;
        const rawDimension = record.productDimensions || record.dimensions;
        const dimension = typeof rawDimension === 'string' ? rawDimension : '';
        const color = typeof record.paintColor === 'string' ? record.paintColor : '';
        const id = getRowId(value);
        const label = typeof code === 'string'
            ? [code, dimension].filter(part => typeof part === 'string' && part).join(' · ')
            : `#${id ?? index + 1}`;
        const identity = id !== undefined && stableIds.has(id) ? `stable id ${id}`
            : product !== undefined ? `product ${product} ${JSON.stringify([dimension, color])}`
            : id !== undefined ? `id ${id}` : `row ${index}`;
        const count = (occurrences.get(identity) ?? 0) + 1;
        occurrences.set(identity, count);
        entries.set(`${identity} ${count}`, { label: count === 1 ? label : `${label} (${count})`, value });
    });
    return entries;
};

export const getStructuredAuditChanges = (previous?: string, next?: string, context?: string): StructuredChanges | null => {
    const { snapshot: oldSnapshot, truncated: oldTruncated } = parseSnapshot(previous);
    const { snapshot: newSnapshot, truncated: newTruncated } = parseSnapshot(next);
    if (oldTruncated || newTruncated) return { rows: [], truncated: true };
    if (!oldSnapshot && !newSnapshot) return null;
    const rows: AuditChange[] = [];
    let visits = 0;
    let truncated = false;
    const limitCollection = <T>(values: T[]) => {
        if (values.length <= maxCollectionSize) return values;
        truncated = true;
        return values.slice(0, maxCollectionSize);
    };

    const compare = (before: AuditNode, after: AuditNode, path: string[]) => {
        if (++visits > maxVisits || path.length > maxDepth) {
            truncated = true;
            return;
        }
        if (Object.is(before, after) || (before == null && after == null)) return;
        if (before != null && after != null && (Array.isArray(before) !== Array.isArray(after) || isRecord(before) !== isRecord(after))) {
            compare(before, undefined, path);
            compare(undefined, after, path);
            return;
        }
        if (Array.isArray(before) || Array.isArray(after)) {
            const oldArray = limitCollection(Array.isArray(before) ? before : []);
            const newArray = limitCollection(Array.isArray(after) ? after : []);
            const oldIds = new Set(uniqueRowIds(oldArray));
            const stableIds = new Set(uniqueRowIds(newArray).filter(id => oldIds.has(id)));
            const oldRows = byIdentity(oldArray, stableIds);
            const newRows = byIdentity(newArray, stableIds);
            for (const key of new Set([...oldRows.keys(), ...newRows.keys()])) {
                if (visits > maxVisits) break;
                const oldRow = oldRows.get(key);
                const newRow = newRows.get(key);
                const label = newRow?.label ?? oldRow?.label;
                if (label) compare(oldRow?.value, newRow?.value, [...path, label]);
            }
            return;
        }
        if (isRecord(before) || isRecord(after)) {
            const oldFields = isRecord(before) ? before : {};
            const newFields = isRecord(after) ? after : {};
            const isOrderPatch = path.length === 0 && context === 'ORDERS'
                && Array.isArray(newFields.items) && !Object.hasOwn(newFields, 'id') && isRecord(before);
            const keys = new Set<string>([...(!isOrderPatch ? limitCollection(Object.keys(oldFields)) : []), ...limitCollection(Object.keys(newFields))]);
            const ordered = [...priority.filter(key => keys.delete(key)), ...keys];
            for (const key of ordered) {
                if (visits > maxVisits) break;
                // Order edits can assign a new item ID without changing any billable detail.
                if (key === 'id' && oldFields.productId != null && oldFields.productId === newFields.productId) continue;
                compare(
                    Object.hasOwn(oldFields, key) ? oldFields[key] : undefined,
                    Object.hasOwn(newFields, key) ? newFields[key] : undefined,
                    [...path, key]
                );
            }
            return;
        }
        rows.push({ path, before, after });
    };

    if (!oldSnapshot && previous) rows.push({ path: [], before: previous, after: undefined });
    if (!newSnapshot && next) rows.push({ path: [], before: undefined, after: next });
    compare(oldSnapshot, newSnapshot, []);
    return { rows, truncated };
};
