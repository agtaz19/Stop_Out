import type { Role } from "@stop-out/engine";

/**
 * Fund card text, one per role (spec: Engine spec, Fund cards). Cards hold
 * no historical references, so they cannot hint at the episodes.
 */
export interface CardText {
  title: string;
  job: string;
  judged: string;
  limits: string;
  wrong: string;
}

export const CARDS: Readonly<Record<Role, CardText>> = {
  macro: {
    title: "Macro",
    job: "Make money in any market. You can be long or short rates and equities.",
    judged: "Against cash. Sitting in T-bills scores exactly average, so you are paid only for views that work.",
    limits: "Gross exposure up to 5 times capital, and DV01 up to $300k per $100M. Equity can range from −200% to +200%. Shorts are allowed.",
    wrong: "Leverage. A correct view held at too large a size can still be closed out by a margin call before it pays.",
  },
  bank: {
    title: "Bank",
    job: "Invest a bank's spare deposits in Treasuries, earning more than the bank pays depositors.",
    judged: "Against a 70% 2-year / 30% 10-year portfolio, on book value.",
    limits:
      "Bonds only, long only, DV01 up to $100k per $100M. Each round's new bond purchases are tagged: available for sale (losses show at once) or held to maturity (losses stay hidden, but the more hidden losses build up, the more likely depositors run).",
    wrong: "Hiding losses instead of managing them, until depositors force the issue.",
  },
  pension: {
    title: "Pension (LDI)",
    job: "Make sure the fund can pay retirees for decades. Your liabilities behave like a very long bond.",
    judged: "On funded status: your assets' return minus your liabilities' return. When rates rise, your liabilities shrink, which helps you.",
    limits: "Bonds up to 150% of capital, using repo to borrow. Equity up to 50%. Repo-financed bonds need margin when prices fall.",
    wrong:
      "Borrowing to match liabilities with no cash buffer. A sharp rise in yields is good for funded status but can force you to sell bonds at the worst moment to meet margin. Keep cash or 2-year notes you have not borrowed against.",
  },
  balanced: {
    title: "Balanced",
    job: "Grow long-term savings with a traditional mix of 60% stocks and 40% 10-year Treasuries.",
    judged: "Against that 60/40 mix.",
    limits: "Long only. Each weight can move up to 20 points from the benchmark. No steepener and no shorts.",
    wrong: "Assuming bonds always cushion stocks. Sometimes both fall together, and a tilt that relied on bonds to offset equity losses fails.",
  },
};

export const BENCHMARK_LABEL = { macro: "Cash", bank: "Benchmark", pension: "Liabilities", balanced: "60/40" } as const;
