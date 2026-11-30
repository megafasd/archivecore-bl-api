import { isGeneralKnowledge, yesShare } from './familiarity.util';

describe('yesShare', () => {
  it('is the share of yes among the yes/no candidates', () => {
    const p = yesShare([
      { token: 'Yes', logprob: Math.log(0.6) },
      { token: 'No', logprob: Math.log(0.2) },
      { token: 'yes', logprob: Math.log(0.2) },
      { token: 'Maybe', logprob: Math.log(0.5) },
    ]);
    expect(p).toBeCloseTo(0.8);
  });

  it('is NaN when neither yes nor no is a candidate', () => {
    expect(yesShare([{ token: 'The', logprob: 0 }])).toBeNaN();
    expect(yesShare([])).toBeNaN();
  });
});

describe('isGeneralKnowledge', () => {
  it('needs both probes to agree', () => {
    expect(isGeneralKnowledge(0.94, 0.95)).toBe(true); // quokka
    expect(isGeneralKnowledge(0.76, 0.34)).toBe(false); // Glimmerfax
    expect(isGeneralKnowledge(0.85, 0.46)).toBe(false); // lanternfish: stays declined
    expect(isGeneralKnowledge(0.95, 0.1)).toBe(false);
  });

  it('never says yes on a failed probe', () => {
    expect(isGeneralKnowledge(NaN, 0.9)).toBe(false);
    expect(isGeneralKnowledge(0.9, NaN)).toBe(false);
  });
});
