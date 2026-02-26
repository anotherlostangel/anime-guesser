export type FirstCorrectStatPlayer = {
  userId: string;
  firstCorrect: number;
};

export type FirstCorrectLeaders = {
  count: number;
  leaderUserIds: string[];
};

export function findFirstCorrectLeaders(
  players: FirstCorrectStatPlayer[]
): FirstCorrectLeaders {
  let topCount = 0;
  for (const player of players) {
    if (player.firstCorrect > topCount) {
      topCount = player.firstCorrect;
    }
  }

  if (topCount <= 0) {
    return {
      count: 0,
      leaderUserIds: [],
    };
  }

  return {
    count: topCount,
    leaderUserIds: players
      .filter((player) => player.firstCorrect === topCount)
      .map((player) => player.userId),
  };
}
