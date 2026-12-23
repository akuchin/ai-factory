import { useRoute, useRouter } from 'vue-router';

export function useQueryState() {
  const route = useRoute();
  const router = useRouter();
  const queryText = (key: string): string => {
    const value = route.query[key];
    return typeof value === 'string' ? value : '';
  };
  function setQuery(patch: Record<string, string | null>) {
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...route.query, ...patch }))
      if (typeof v === 'string' && v !== '') next[k] = v;
    void router.replace({ query: next });
  }
  return { queryText, setQuery };
}
