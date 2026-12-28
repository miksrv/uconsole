import React from 'react'

import { Icon } from '../../components/Icon'
import { Popover } from '../../components/Popover'
import { PLACE_ICONS, PlaceIcon, placeIconTitle } from '../../map/placeIcons'

/** All the icons in one grid, the first cell takes the icon away. No search, no last used ones (the user's choice). */
export const PlaceIconPicker: React.FC<{ anchor: HTMLElement; current: string; onPick: (icon: string) => void; onClose: () => void }> = ({
    anchor,
    current,
    onPick,
    onClose
}) => (
    <Popover
        anchor={anchor}
        className='emoji-pop'
        label='Icon of the point'
        onClose={onClose}
    >
        <div className='emoji-list'>
            <div className='emoji-grid'>
                {['', ...PLACE_ICONS].map((name) => (
                    <button
                        key={name}
                        type='button'
                        className={name === current ? 'active' : undefined}
                        title={name ? placeIconTitle(name) : 'No icon'}
                        aria-label={name ? placeIconTitle(name) : 'No icon'}
                        aria-pressed={name === current}
                        onClick={() => {
                            onClose()
                            onPick(name)
                        }}
                    >
                        {name ? (
                            <PlaceIcon
                                name={name}
                                size={18}
                            />
                        ) : (
                            <Icon name='close' />
                        )}
                    </button>
                ))}
            </div>
        </div>
    </Popover>
)
