import React, { useEffect, useState } from 'react'

import { Button, Loading, Notice, SettingGroup, SettingRow, useToast } from '../../components/ui'
import { api, type BtMine } from '../../lib/api'
import { bluetoothKind, formatMeters, plural } from '../../lib/format'

/**
 * My Bluetooth devices, in the track settings window: kept off the maps and the heat map. Paired ones come
 * from the uConsole's Bluetooth; others are added from the suggestions. Changes apply at once (no Save).
 */
export const MyBluetooth: React.FC = () => {
    const toast = useToast()
    const [mine, setMine] = useState<BtMine>()
    const [failed, setFailed] = useState<string>()
    const [busy, setBusy] = useState<string>()

    useEffect(() => {
        api.bluetooth.mine().then(setMine, (e: Error) => setFailed(e.message))
    }, [])

    const change = async (address: string, action: 'add' | 'remove' | 'dismiss', name?: string | null) => {
        setBusy(address + action)
        try {
            setMine(await api.bluetooth.change(address, action, name))
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(undefined)
        }
    }

    if (!mine) {
        return (
            <SettingGroup title='My Bluetooth devices'>
                <div className='setting-note'>{failed ? <Notice tone='error'>{failed}</Notice> : <Loading inline />}</div>
            </SettingGroup>
        )
    }
    return (
        <SettingGroup title='My Bluetooth devices'>
            <div className='dim small setting-note'>
                Hidden on the maps. Devices that move with you over {formatMeters(mine.rule.meters)} are hidden on their own
                {mine.lastTrack ? `: ${mine.lastTrack.moving} on the last track.` : '.'}
            </div>
            {mine.devices.map((d) => (
                <SettingRow
                    key={d.address}
                    name={d.name || bluetoothKind({ ...d, own: false }) || d.address}
                    hint={[bluetoothKind({ ...d, own: false }), d.paired ? 'paired' : 'added', d.address].filter(Boolean).join(' · ')}
                >
                    {!d.paired && (
                        <Button
                            size='sm'
                            busy={busy === d.address + 'remove'}
                            onClick={() => void change(d.address, 'remove')}
                        >
                            Remove
                        </Button>
                    )}
                </SettingRow>
            ))}
            {mine.suggested.map((d) => (
                <SettingRow
                    key={d.address}
                    name={d.name || bluetoothKind(d) || d.address}
                    hint={[bluetoothKind(d), `with you on ${plural(d.tracks, 'track')}`, d.address].filter(Boolean).join(' · ')}
                >
                    <Button
                        size='sm'
                        busy={busy === d.address + 'dismiss'}
                        onClick={() => void change(d.address, 'dismiss')}
                    >
                        Not mine
                    </Button>
                    <Button
                        size='sm'
                        variant='primary'
                        busy={busy === d.address + 'add'}
                        onClick={() => void change(d.address, 'add', d.name)}
                    >
                        Mine
                    </Button>
                </SettingRow>
            ))}
            {mine.suggested.length === 0 && (
                <div className='dim small setting-note'>
                    Suggestions appear once a device travels with you on {plural(mine.rule.tracks, 'track')}.
                </div>
            )}
        </SettingGroup>
    )
}
