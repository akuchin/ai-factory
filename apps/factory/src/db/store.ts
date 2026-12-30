import pg from 'pg';
import { Changes } from './changes';
import { RepositoryRepository } from './repositories';
import { EnvironmentCheckRepository } from './environment-checks';
import { OnboardingRepository } from './onboarding';
import { TaskRepository } from './tasks';
import { ScreenshotRepository } from './screenshots';
import { StoryRepository } from './stories';
import { RunLogRepository } from './run-logs';
import { RunRepository } from './runs';
import { errorMessage, log } from '../util';
import { SpecRepository } from './spec';
import { CommentRepository } from './comments';
import { PrRepository } from './prs';
import { ReportRepository } from './reports';
import { RunnerRepository } from './runners';
import { ApiTokenRepository } from './api-tokens';
import { ProfileRepository } from './profiles';
import { TaskNotificationRepository } from './task-notifications';
import { ToolLockRepository } from './tool-locks';
import { SavedBranchRepository } from './saved-branches';

export class Store {
  readonly changes: Changes;
  readonly repositories: RepositoryRepository;
  readonly environmentChecks: EnvironmentCheckRepository;
  readonly onboarding: OnboardingRepository;
  readonly tasks: TaskRepository;
  readonly stories: StoryRepository;
  readonly screenshots: ScreenshotRepository;
  readonly runs: RunRepository;
  readonly runLogs: RunLogRepository;
  readonly spec: SpecRepository;
  readonly comments: CommentRepository;
  readonly prs: PrRepository;
  readonly reports: ReportRepository;
  readonly runners: RunnerRepository;
  readonly apiTokens: ApiTokenRepository;
  readonly profiles: ProfileRepository;
  readonly taskNotifications: TaskNotificationRepository;
  readonly toolLocks: ToolLockRepository;
  readonly savedBranches: SavedBranchRepository;

  constructor(readonly pool: pg.Pool) {
    this.changes = new Changes(pool);
    this.repositories = new RepositoryRepository(pool, this.changes);
    this.environmentChecks = new EnvironmentCheckRepository(pool, this.changes);
    this.onboarding = new OnboardingRepository(pool, this.changes);
    this.tasks = new TaskRepository(pool, this.changes);
    this.stories = new StoryRepository(pool, this.changes);
    this.screenshots = new ScreenshotRepository(pool);
    this.runs = new RunRepository(pool, this.changes);
    this.runLogs = new RunLogRepository(pool);
    this.spec = new SpecRepository(pool, this.changes);
    this.comments = new CommentRepository(pool, this.changes);
    this.prs = new PrRepository(pool, this.changes);
    this.reports = new ReportRepository(pool, this.changes);
    this.runners = new RunnerRepository(pool, this.changes);
    this.apiTokens = new ApiTokenRepository(pool);
    this.profiles = new ProfileRepository(pool);
    this.taskNotifications = new TaskNotificationRepository(pool);
    this.toolLocks = new ToolLockRepository(pool);
    this.savedBranches = new SavedBranchRepository(pool);
  }

  static connect(url: string): Store {
    const pool = new pg.Pool({ connectionString: url, max: 10 });
    pool.on('error', (err) => log('db', `A database connection was lost: ${errorMessage(err)}`));
    return new Store(pool);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
