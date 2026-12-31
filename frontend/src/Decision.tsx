import type { Plan } from './api'
import { describeOutcome, formatValues, QUESTIONS } from './decisionText'
import { routeLetter } from './risk'

/** Shows each question the app asked about this trip, and where it stopped. */
export function Decision({ plan }: { plan: Plan }) {
  const letters = plan.routes.map((_, i) => routeLetter(i))
  const lettersOf = (ids: string[]) => letters.filter((_, i) => ids.includes(plan.routes[i].id))
  return (
    <details className="decision" open>
      <summary>How this was decided</summary>
      <table>
        <thead>
          <tr>
            <th scope="col">Question</th>
            {letters.map((letter) => (
              <th key={letter} scope="col">
                <span className="visually-hidden">Route </span>
                {letter}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {QUESTIONS.map(([rule, question]) => {
            const at = plan.decision.findIndex((step) => step.rule === rule)
            const step = plan.decision[at]
            if (!step) {
              return (
                <tr key={rule} className="unused">
                  <th scope="row">{question}</th>
                  <td colSpan={letters.length}>Not needed</td>
                </tr>
              )
            }
            const before = at ? lettersOf(plan.decision[at - 1].left) : letters
            const after = lettersOf(step.left)
            const values = formatValues(step)
            return (
              <tr key={rule}>
                <th scope="row">
                  {question}
                  <span>{describeOutcome(rule, before, after)}</span>
                </th>
                {letters.map((letter, i) => (
                  <td key={letter} className={after.includes(letter) ? undefined : 'out'}>
                    {values[i]}
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </details>
  )
}
