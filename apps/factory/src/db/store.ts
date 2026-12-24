import pg from 'pg';
import { Changes } from './changes';
import { RepositoryRepository } from './repositories';
import { EnvironmentCheckRepository } from './environment-checks';
import { OnboardingRepository } from './onboarding';
import { TaskRepository } from './tasks';
import { StoryRepository } from './stories';
import { RunRepository } from './runs';
import { SpecRepository } from './spec';
import { CommentRepository } from './comments';
import { PrRepository } from './prs';
import { ReportRepository } from './reports';
import { RunnerRepository } from './runners';
import { ApiTokenRepository } from './api-tokens';
import { ProfileRepository } from './profiles';
import { TaskNotificationRepository } from './task-notifications';
import { ToolLockRepository } from './tool-locks';

export class Store {
  readonly changes: Changes;
  readonly repositories: RepositoryRepository;
  readonly environmentChecks: EnvironmentCheckRepository;
  readonly onboarding: OnboardingRepository;
  readonly tasks: TaskRepository;
  readonly stories: StoryRepository;
  readonly runs: RunRepository;
  readonly spec: SpecRepository;
  readonly comments: CommentRepository;
  readonly prs: PrRepository;
  readonly reports: ReportRepository;
  readonly runners: RunnerRepository;
  readonly apiTokens: ApiTokenRepository;
  readonly profiles: ProfileRepository;
  readonly taskNotifications: TaskNotificationRepository;
  readonly toolLocks: ToolLockRepository;

  constructor(readonly pool: pg.Pool) {
    this.changes = new Changes(pool);
    this.repositories = new RepositoryRepository(pool, this.changes);
    this.environmentChecks = new EnvironmentCheckRepository(pool, this.changes);
    this.onboarding = new OnboardingRepository(pool, this.changes);
    this.tasks = new TaskRepository(pool, this.changes);
    this.stories = new StoryRepository(pool, this.changes);
    this.runs = new RunRepository(pool, this.changes);
    this.spec = new SpecRepository(pool, this.changes);
    this.comments = new CommentRepository(pool, this.changes);
    this.prs = new PrRepository(pool, this.changes);
    this.reports = new ReportRepository(pool, this.changes);
    this.runners = new RunnerRepository(pool, this.changes);
    this.apiTokens = new ApiTokenRepository(pool);
    this.profiles = new ProfileRepository(pool);
    this.taskNotifications = new TaskNotificationRepository(pool);
    this.toolLocks = new ToolLockRepository(pool);
  }

  static connect(url: string): Store {
    return new Store(new pg.Pool({ connectionString: url, max: 10 }));
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  notifyLabelsChanged: Changes['labelsChanged'] = () => this.changes.labelsChanged();

  syncRepositories: RepositoryRepository['syncRepositories'] = (...a) => this.repositories.syncRepositories(...a);
  setRepoPoll: RepositoryRepository['setRepoPoll'] = (...a) => this.repositories.setRepoPoll(...a);
  setRepoChecks: RepositoryRepository['setRepoChecks'] = (...a) => this.repositories.setRepoChecks(...a);
  listRepositories: RepositoryRepository['listRepositories'] = (...a) => this.repositories.listRepositories(...a);

  startOnboarding: OnboardingRepository['startOnboarding'] = (...a) => this.onboarding.startOnboarding(...a);
  saveOnboarding: OnboardingRepository['saveOnboarding'] = (...a) => this.onboarding.saveOnboarding(...a);
  getOnboarding: OnboardingRepository['getOnboarding'] = (...a) => this.onboarding.getOnboarding(...a);

  startEnvironmentCheck: EnvironmentCheckRepository['startEnvironmentCheck'] = (...a) =>
    this.environmentChecks.startEnvironmentCheck(...a);
  finishEnvironmentCheck: EnvironmentCheckRepository['finishEnvironmentCheck'] = (...a) =>
    this.environmentChecks.finishEnvironmentCheck(...a);
  getEnvironmentCheck: EnvironmentCheckRepository['getEnvironmentCheck'] = (...a) =>
    this.environmentChecks.getEnvironmentCheck(...a);
  listEnvironmentChecks: EnvironmentCheckRepository['listEnvironmentChecks'] = (...a) =>
    this.environmentChecks.listEnvironmentChecks(...a);
  setBaselineCheck: EnvironmentCheckRepository['setBaselineCheck'] = (...a) =>
    this.environmentChecks.setBaselineCheck(...a);
  getBaselineCheck: EnvironmentCheckRepository['getBaselineCheck'] = (...a) =>
    this.environmentChecks.getBaselineCheck(...a);

  ensureTask: TaskRepository['ensureTask'] = (...a) => this.tasks.ensureTask(...a);
  setLabeledAt: TaskRepository['setLabeledAt'] = (...a) => this.tasks.setLabeledAt(...a);
  saveTaskSettings: TaskRepository['saveTaskSettings'] = (...a) => this.tasks.saveTaskSettings(...a);
  setTargetBranch: TaskRepository['setTargetBranch'] = (...a) => this.tasks.setTargetBranch(...a);
  startedTaskExists: TaskRepository['startedTaskExists'] = (...a) => this.tasks.startedTaskExists(...a);
  markWorkflowStarted: TaskRepository['markWorkflowStarted'] = (...a) => this.tasks.markWorkflowStarted(...a);
  tasksWithoutPr: TaskRepository['tasksWithoutPr'] = (...a) => this.tasks.tasksWithoutPr(...a);
  syncLabelPresence: TaskRepository['syncLabelPresence'] = (...a) => this.tasks.syncLabelPresence(...a);
  setTaskState: TaskRepository['setTaskState'] = (...a) => this.tasks.setTaskState(...a);
  taskRepos: TaskRepository['taskRepos'] = (...a) => this.tasks.taskRepos(...a);
  listLiveTasks: TaskRepository['listLiveTasks'] = (...a) => this.tasks.listLiveTasks(...a);
  tasksInStates: TaskRepository['tasksInStates'] = (...a) => this.tasks.tasksInStates(...a);
  finishedTasks: TaskRepository['finishedTasks'] = (...a) => this.tasks.finishedTasks(...a);
  countFinished: TaskRepository['countFinished'] = (...a) => this.tasks.countFinished(...a);
  countTasks: TaskRepository['countTasks'] = (...a) => this.tasks.countTasks(...a);
  getTask: TaskRepository['getTask'] = (...a) => this.tasks.getTask(...a);
  setTaskPipeline: TaskRepository['setTaskPipeline'] = (...a) => this.tasks.setTaskPipeline(...a);
  setTaskWithRepos: TaskRepository['setTaskWithRepos'] = (...a) => this.tasks.setTaskWithRepos(...a);
  getTaskExtra: TaskRepository['getTaskExtra'] = (...a) => this.tasks.getTaskExtra(...a);
  lastIssueBody: TaskRepository['lastIssueBody'] = (...a) => this.tasks.lastIssueBody(...a);
  setStatusLabel: TaskRepository['setStatusLabel'] = (...a) => this.tasks.setStatusLabel(...a);

  upsertStories: StoryRepository['upsertStories'] = (...a) => this.stories.upsertStories(...a);
  listStories: StoryRepository['listStories'] = (...a) => this.stories.listStories(...a);
  stateLog: StoryRepository['stateLog'] = (...a) => this.stories.stateLog(...a);
  setStorySkipped: StoryRepository['setStorySkipped'] = (...a) => this.stories.setStorySkipped(...a);
  removeStory: StoryRepository['removeStory'] = (...a) => this.stories.removeStory(...a);
  setMergedSha: StoryRepository['setMergedSha'] = (...a) => this.stories.setMergedSha(...a);
  makeEpic: StoryRepository['makeEpic'] = (...a) => this.stories.makeEpic(...a);
  setBaseBranch: StoryRepository['setBaseBranch'] = (...a) => this.stories.setBaseBranch(...a);

  markInterrupted: RunRepository['markInterrupted'] = (...a) => this.runs.markInterrupted(...a);
  markAllDetached: RunRepository['markAllDetached'] = (...a) => this.runs.markAllDetached(...a);
  detachRun: RunRepository['detachRun'] = (...a) => this.runs.detachRun(...a);
  claimDetached: RunRepository['claimDetached'] = (...a) => this.runs.claimDetached(...a);
  findReconnectRun: RunRepository['findReconnectRun'] = (...a) => this.runs.findReconnectRun(...a);
  expireDetached: RunRepository['expireDetached'] = (...a) => this.runs.expireDetached(...a);
  hasSpecRunner: RunRepository['hasSpecRunner'] = (...a) => this.runs.hasSpecRunner(...a);
  previousOutcomes: RunRepository['previousOutcomes'] = (...a) => this.runs.previousOutcomes(...a);
  startRun: RunRepository['startRun'] = (...a) => this.runs.startRun(...a);
  setRunRunner: RunRepository['setRunRunner'] = (...a) => this.runs.setRunRunner(...a);
  setRunWaitingFor: RunRepository['setRunWaitingFor'] = (...a) => this.runs.setRunWaitingFor(...a);
  finishRun: RunRepository['finishRun'] = (...a) => this.runs.finishRun(...a);
  listRuns: RunRepository['listRuns'] = (...a) => this.runs.listRuns(...a);
  getRun: RunRepository['getRun'] = (...a) => this.runs.getRun(...a);
  latestCheckpoint: RunRepository['latestCheckpoint'] = (...a) => this.runs.latestCheckpoint(...a);
  saveCheckpoint: RunRepository['saveCheckpoint'] = (...a) => this.runs.saveCheckpoint(...a);
  checkpointVersion: RunRepository['checkpointVersion'] = (...a) => this.runs.checkpointVersion(...a);

  latestSpec: SpecRepository['latestSpec'] = (...a) => this.spec.latestSpec(...a);
  saveSpec: SpecRepository['saveSpec'] = (...a) => this.spec.saveSpec(...a);
  listSpecVersions: SpecRepository['listSpecVersions'] = (...a) => this.spec.listSpecVersions(...a);
  getSpecVersion: SpecRepository['getSpecVersion'] = (...a) => this.spec.getSpecVersion(...a);
  saveAnswers: SpecRepository['saveAnswers'] = (...a) => this.spec.saveAnswers(...a);
  getTranslations: SpecRepository['getTranslations'] = (...a) => this.spec.getTranslations(...a);
  saveTranslations: SpecRepository['saveTranslations'] = (...a) => this.spec.saveTranslations(...a);
  addProblem: SpecRepository['addProblem'] = (...a) => this.spec.addProblem(...a);
  listProblems: SpecRepository['listProblems'] = (...a) => this.spec.listProblems(...a);
  latestProblem: SpecRepository['latestProblem'] = (...a) => this.spec.latestProblem(...a);
  resolveProblem: SpecRepository['resolveProblem'] = (...a) => this.spec.resolveProblem(...a);
  setSpecChanges: SpecRepository['setSpecChanges'] = (...a) => this.spec.setSpecChanges(...a);
  setApprovedSpec: SpecRepository['setApprovedSpec'] = (...a) => this.spec.setApprovedSpec(...a);

  listComments: CommentRepository['listComments'] = (...a) => this.comments.listComments(...a);
  addComment: CommentRepository['addComment'] = (...a) => this.comments.addComment(...a);
  setCommentTranslation: CommentRepository['setCommentTranslation'] = (...a) =>
    this.comments.setCommentTranslation(...a);
  commentAuthor: CommentRepository['commentAuthor'] = (...a) => this.comments.commentAuthor(...a);
  removeOpenComment: CommentRepository['removeOpenComment'] = (...a) => this.comments.removeOpenComment(...a);
  resolveComment: CommentRepository['resolveComment'] = (...a) => this.comments.resolveComment(...a);
  openComments: CommentRepository['openComments'] = (...a) => this.comments.openComments(...a);
  markCommentsSent: CommentRepository['markCommentsSent'] = (...a) => this.comments.markCommentsSent(...a);
  applyReplies: CommentRepository['applyReplies'] = (...a) => this.comments.applyReplies(...a);

  setTaskBranch: PrRepository['setTaskBranch'] = (...a) => this.prs.setTaskBranch(...a);
  setTaskRepoBranch: PrRepository['setTaskRepoBranch'] = (...a) => this.prs.setTaskRepoBranch(...a);
  setTaskRepoPr: PrRepository['setTaskRepoPr'] = (...a) => this.prs.setTaskRepoPr(...a);
  listTaskRepos: PrRepository['listTaskRepos'] = (...a) => this.prs.listTaskRepos(...a);
  setTaskPr: PrRepository['setTaskPr'] = (...a) => this.prs.setTaskPr(...a);
  listFollowedPrs: PrRepository['listFollowedPrs'] = (...a) => this.prs.listFollowedPrs(...a);
  setPrChecksMark: PrRepository['setPrChecksMark'] = (...a) => this.prs.setPrChecksMark(...a);
  startCiRound: PrRepository['startCiRound'] = (...a) => this.prs.startCiRound(...a);
  setPrConflict: PrRepository['setPrConflict'] = (...a) => this.prs.setPrConflict(...a);
  pushedSha: PrRepository['pushedSha'] = (...a) => this.prs.pushedSha(...a);
  setPushedSha: PrRepository['setPushedSha'] = (...a) => this.prs.setPushedSha(...a);
  startPrRound: PrRepository['startPrRound'] = (...a) => this.prs.startPrRound(...a);
  prReviewInput: PrRepository['prReviewInput'] = (...a) => this.prs.prReviewInput(...a);
  prRoundCiFailures: PrRepository['prRoundCiFailures'] = (...a) => this.prs.prRoundCiFailures(...a);
  setPrRoundSync: PrRepository['setPrRoundSync'] = (...a) => this.prs.setPrRoundSync(...a);
  prRoundInfo: PrRepository['prRoundInfo'] = (...a) => this.prs.prRoundInfo(...a);
  saveTriage: PrRepository['saveTriage'] = (...a) => this.prs.saveTriage(...a);
  listPrRounds: PrRepository['listPrRounds'] = (...a) => this.prs.listPrRounds(...a);
  savePrReplies: PrRepository['savePrReplies'] = (...a) => this.prs.savePrReplies(...a);
  unpostedPrReplies: PrRepository['unpostedPrReplies'] = (...a) => this.prs.unpostedPrReplies(...a);
  markPrReplied: PrRepository['markPrReplied'] = (...a) => this.prs.markPrReplied(...a);
  listPrReviews: PrRepository['listPrReviews'] = (...a) => this.prs.listPrReviews(...a);
  prRoundReviewers: PrRepository['prRoundReviewers'] = (...a) => this.prs.prRoundReviewers(...a);
  setPrEnd: PrRepository['setPrEnd'] = (...a) => this.prs.setPrEnd(...a);

  flowFacts: ReportRepository['flowFacts'] = (...a) => this.reports.flowFacts(...a);

  syncRunners: RunnerRepository['syncRunners'] = (...a) => this.runners.syncRunners(...a);
  setRunnerBusy: RunnerRepository['setRunnerBusy'] = (...a) => this.runners.setRunnerBusy(...a);
  setRunnerPower: RunnerRepository['setRunnerPower'] = (...a) => this.runners.setRunnerPower(...a);
  touchRunners: RunnerRepository['touchRunners'] = (...a) => this.runners.touchRunners(...a);
  listRunners: RunnerRepository['listRunners'] = (...a) => this.runners.listRunners(...a);
}
