export type CourseId = '30' | '60';

export const examDays: Record<CourseId, string[]> = {
  '30': ['15', '30'],
  '60': ['30', '60'],
};

export function isExamDay(courseId: CourseId, day: string): boolean {
  return examDays[courseId].includes(day);
}

export function carryOverPrefix(
  completedLegacy: string[],
  coverage: Record<string, string[]>,
): string[] {
  const covered = new Set(completedLegacy
    .filter(day => /^[1-9][0-9]?$/.test(day) && Number(day) <= 30 && !isExamDay('30', day))
    .flatMap(day => Array.isArray(coverage[day]) ? coverage[day] : []));
  const prefix: string[] = [];
  for (let day = 1; day <= 60; day += 1) {
    const id = String(day);
    if (isExamDay('60', id) || !covered.has(id)) break;
    prefix.push(id);
  }
  return prefix;
}
