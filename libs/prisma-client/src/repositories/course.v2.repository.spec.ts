import { bayesianRating, meanScore, rankIdsByScore, RATING_PRIOR_WEIGHT } from './course.v2.repository'

// DB 저장 방식과 같게: 각 *_sum = Σ(가중치 × 점수 × 3), 세 합을 더한 값
const scoreSumOf = (weight: number, avgOfThree: number) => weight * avgOfThree * 9

describe('meanScore', () => {
  it('converts DB sums back to the 0-5 average', () => {
    expect(meanScore(scoreSumOf(6, 4), 6)).toBeCloseTo(4)
  })

  it('returns 0 when there is no weight', () => {
    expect(meanScore(0, 0)).toBe(0)
  })
})

describe('bayesianRating', () => {
  const globalMean = 3.5

  it('pulls a course with few reviews toward the global mean', () => {
    // 후기 1개 만점(가중치 2) → (10×3.5 + 2×5) / 12
    expect(bayesianRating(scoreSumOf(2, 5), 2, globalMean)).toBeCloseTo(3.75)
  })

  it('keeps a course with many reviews close to its own average', () => {
    // 가중치 60, 평균 4.5 → (10×3.5 + 60×4.5) / 70
    expect(bayesianRating(scoreSumOf(60, 4.5), 60, globalMean)).toBeCloseTo(4.357, 3)
  })

  it('ranks many good reviews above one perfect review', () => {
    const onePerfect = bayesianRating(scoreSumOf(2, 5), 2, globalMean)
    const manyGood = bayesianRating(scoreSumOf(60, 4.5), 60, globalMean)
    expect(manyGood).toBeGreaterThan(onePerfect)
  })

  it('uses C = 10 by default', () => {
    expect(RATING_PRIOR_WEIGHT).toBe(10)
    expect(bayesianRating(0, 0, globalMean)).toBeCloseTo(globalMean)
  })
})

describe('rankIdsByScore', () => {
  it('sorts by score desc and puts ids without a score last', () => {
    const scores = new Map([
      [1, 0.5],
      [3, 2],
      [4, 1.2],
    ])
    expect(rankIdsByScore([1, 2, 3, 4], scores)).toEqual([3, 4, 1, 2])
  })

  it('keeps input (code) order for ties and unscored ids', () => {
    const scores = new Map([
      [2, 1],
      [4, 1],
    ])
    expect(rankIdsByScore([1, 2, 3, 4, 5], scores)).toEqual([2, 4, 1, 3, 5])
  })

  it('does not mutate the input', () => {
    const ids = [1, 2]
    rankIdsByScore(ids, new Map([[2, 1]]))
    expect(ids).toEqual([1, 2])
  })
})
