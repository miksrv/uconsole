import React from 'react'

import { Icon, type IconName } from '../../components/Icon'
import { Badge, Card, Empty } from '../../components/ui'
import { api, type HealthCheck, type HealthState } from '../../lib/api'
import { plural } from '../../lib/format'
import { usePoll } from '../../lib/usePoll'

const MARK: Record<HealthState, { icon: IconName; word: string }> = {
    ok: { icon: 'check', word: 'OK' },
    warn: { icon: 'warning', word: 'Warning' },
    fail: { icon: 'alert', word: 'Problem' },
    off: { icon: 'minus', word: 'Off' },
    unknown: { icon: 'minus', word: 'Not checked' }
}

const Line: React.FC<{ check: HealthCheck }> = ({ check }) => {
    const mark = MARK[check.state]
    const body = (
        <>
            <span
                className={`health-mark ${check.state}`}
                title={mark.word}
                aria-label={mark.word}
            >
                <Icon
                    name={mark.icon}
                    size={14}
                />
            </span>
            <span className='health-label'>{check.label}</span>
            <span
                className='health-text'
                title={check.text}
            >
                {check.text}
            </span>
        </>
    )
    return check.link ? (
        <a
            className='health-row'
            href={check.link}
        >
            {body}
        </a>
    ) : (
        <div className='health-row'>{body}</div>
    )
}

/**
 * Is everything working: one checklist line per part (power, SD card, clock, radios, GPS, the last shutdown), and
 * last, while there is a printer, whether the teletype is on (the hub sends it as one more line).
 */
export const HealthCard: React.FC = () => {
    const health = usePoll(api.health, 30000)
    const checks = health.data?.checks ?? []
    const bad = checks.filter((c) => c.state === 'fail').length
    const warn = checks.filter((c) => c.state === 'warn').length
    return (
        <Card
            title='Health'
            icon='health'
            color='blue'
            pad={false}
            aside={
                health.data ? (
                    bad ? (
                        <Badge tone='red'>{plural(bad, 'problem')}</Badge>
                    ) : warn ? (
                        <Badge tone='amber'>{plural(warn, 'warning')}</Badge>
                    ) : (
                        <Badge tone='green'>All good</Badge>
                    )
                ) : null
            }
        >
            {checks.length ? (
                <div className='health-list'>
                    {checks.map((c) => (
                        <Line
                            key={c.id}
                            check={c}
                        />
                    ))}
                </div>
            ) : (
                <Empty>{health.error ? health.error.message : 'Checking…'}</Empty>
            )}
        </Card>
    )
}
