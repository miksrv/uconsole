import type { PrintResult } from './api'

/** What a finished print says: "Printed, battery 85 %", and to charge the printer when it is low. */
export const printedText = ({ percent, low }: PrintResult): string =>
    percent === null ? 'Printed.' : `Printed, battery ${percent} %${low ? ': charge the printer.' : '.'}`
