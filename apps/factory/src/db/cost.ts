export const totalCostSql = (alias: string) =>
  `${alias}.cost_usd + coalesce((select sum(s.cost_usd) from tasks s where s.epic_id = ${alias}.id), 0)`;
