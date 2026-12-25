export function makeOverlayableDictionary<V extends Record<string, unknown>>(
    baseData: Record<string, V>,
    layers: Record<string, Record<string, Partial<V>>>,
    deduceLayer: (key: string, extra: unknown) => string | undefined,
) {
    return {
        keys: () => Object.keys(baseData),
        has: (key: string) => baseData[key] !== undefined,
        get(key: string, attr: string, extra?: unknown) {
            const layer = deduceLayer(key, extra);
            const base = baseData[key]?.[attr];
            if (layer === undefined) return base;
            return layers[layer]?.[key]?.[attr] ?? base;
        },
    };
}
