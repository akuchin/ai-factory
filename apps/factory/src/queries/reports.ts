import { findRepo } from '../config/select';
import { parsePeriod } from '@ai-factory/shared';
import type { ConfigHolder } from '../config-holder';
import type { Store } from '../db/store';
import { buildFlowReport } from '../reports/flow';

export interface ReportQueriesDeps {
  store: { reports: Pick<Store['reports'], 'flowFacts'> };
  holder: ConfigHolder;
}

export interface ViewerRights {
  admin: boolean;
  canView: (repo: string) => boolean;
}

export function createReportQueries({ store, holder }: ReportQueriesDeps) {
  return {
    async flowReport(rights: ViewerRights, query: { repo?: string; from?: string; to?: string }) {
      const repo = query.repo ? query.repo : null;
      const config = holder.current();
      if (repo && (!findRepo(config, repo) || !rights.canView(repo))) {
        return { ok: false as const, error: `The repository ${repo} is not in factory.yaml.` };
      }
      let repos: string[] | null = null;
      if (repo) repos = [repo];
      else if (!rights.admin) repos = config.repositories.map((r) => r.repo).filter(rights.canView);
      const now = new Date();
      const fromText = query.from ?? holder.current().reports.defaultFrom;
      const period = parsePeriod(fromText, query.to ?? '', now);
      if (!period.ok) return { ok: false as const, error: period.error };
      const facts = await store.reports.flowFacts(repos, period.from, period.to);
      return {
        ok: true as const,
        report: { ...buildFlowReport({ repo, from: period.from, to: period.to, now, ...facts }), fromText },
      };
    },
  };
}

export type ReportQueries = ReturnType<typeof createReportQueries>;
