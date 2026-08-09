/** The run-state namespace a `{{ }}` reference reads from (its leading segment). */
export enum TemplateSource {
  Outputs = 'outputs',
  Vars = 'vars',
  Input = 'input',
  Answers = 'answers',
}
