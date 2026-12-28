import { computed, ref, watch } from 'vue';
import { api } from '../api';
import { parsePage, parseTab } from '../board';
import { useQueryState } from './useQueryState';

const ALL_REPOS = 'all';
const TYPING_MS = 250;

export function useBoardFilters() {
  const { queryText, setQuery } = useQueryState();
  const tab = computed(() => parseTab(queryText('tab')));
  const repo = computed(() => queryText('repo') || null);
  const search = computed(() => queryText('q'));
  const page = computed(() => parsePage(queryText('page')));
  const setPage = (p: number) => setQuery({ page: p === 1 ? null : String(p) });
  const filtered = computed(() => tab.value !== 'all' || repo.value !== null || search.value.trim() !== '');

  const searchInput = ref(search.value);
  watch(search, (v) => (searchInput.value = v));
  let typing: ReturnType<typeof setTimeout> | null = null;
  watch(searchInput, (v) => {
    if (typing) clearTimeout(typing);
    typing = setTimeout(() => {
      if (v.trim() !== search.value.trim()) setQuery({ q: v.trim(), page: null });
    }, TYPING_MS);
  });

  const repos = ref<string[]>([]);
  void api
    .repositories()
    .then((list) => (repos.value = list.map((r) => r.repo)))
    .catch(() => undefined);
  const repoItems = computed(() => [
    { label: 'All repositories', value: ALL_REPOS },
    ...repos.value.map((r) => ({ label: r, value: r })),
  ]);
  const repoModel = computed({
    get: () => repo.value ?? ALL_REPOS,
    set: (v: string) => setQuery({ repo: v === ALL_REPOS ? null : v, page: null }),
  });
  const filterModel = computed({
    get: () => tab.value,
    set: (v: string | number) => setQuery({ tab: v === 'all' ? null : String(v), page: null }),
  });

  function clearFilters() {
    searchInput.value = '';
    setQuery({ tab: null, repo: null, q: null, page: null });
  }

  return { tab, repo, search, page, setPage, filtered, clearFilters, searchInput, repoItems, repoModel, filterModel };
}
