import { parsePeriod } from '@ai-factory/shared';
import type { ConfigHolder } from '../config-holder';
import type { Store } from '../db/store';
import { buildFlowReport } from '../reports/flow';

export interface ReportQueriesDeps {
  store: Pick<Store, 'flowFacts'>;
  holder: ConfigHolder;
}

export interface ViewerRights {
  admin: boolean;
  canView: (repo: string) => boolean;
}

export function createReportQueries({ store, holder }: ReportQueriesDeps) {
  return {
    /**
     * No repo: all repositories.
     * from and to: a date, an ISO time, or a time before now, for example "-14 days".
     * The default period is the last 30 days.
     */
    async flowReport(rights: ViewerRights, query: { repo?: string; from?: string; to?: string }) {
      const repo = query.repo ? query.repo : null;
      const config = holder.current();
      // A hidden repository gives the same error as an unknown one.
      if (repo && (!config.repositories.some((r) => r.repo === repo) || !rights.canView(repo))) {
        return { ok: false as const, error: `The repository ${repo} is not in factory.yaml.` };
      }
      let repos: string[] | null = null;
      if (repo) repos = [repo];
      else if (!rights.admin) repos = config.repositories.map((r) => r.repo).filter(rights.canView);
      const now = new Date();
      const fromText = query.from ?? holder.current().reports.defaultFrom;
      const period = parsePeriod(fromText, query.to ?? '', now);
      if (!period.ok) return { ok: false as const, error: period.error };
      const facts = await store.flowFacts(repos, period.from, period.to);
      return {
        ok: true as const,
        report: { ...buildFlowReport({ repo, from: period.from, to: period.to, now, ...facts }), fromText },
      };
    },
  };
}

export type ReportQueries = ReturnType<typeof createReportQueries>;
