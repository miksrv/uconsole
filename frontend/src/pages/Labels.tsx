import React from 'react'

import { Empty, PageHead } from '../components/ui'
import { useHub } from '../lib/hub'

import { LabelEditor } from './labels/Editor'

/** Labels: the editor of the user's own strips. Like all of printing, not there until a printer is added and on. */
export const LabelsPage: React.FC = () => {
    const hub = useHub()
    if (!hub.printing) {
        return (
            <div className='page'>
                <PageHead title='Labels' />
                <Empty pane>
                    {hub.printer === undefined
                        ? 'Loading…'
                        : 'Labels are printed on a thermal printer. Add one and turn it on in Settings, and this page becomes an editor for it.'}
                </Empty>
            </div>
        )
    }
    return <LabelEditor />
}
