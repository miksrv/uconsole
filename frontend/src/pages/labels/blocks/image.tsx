import React from 'react'

import { Button, Tabs } from '../../../components/ui'
import { api } from '../../../lib/api'

import { Range, useAlive } from '../controls'
import type { ImageBlock } from '../model'
import type { BlockPlugin, ControlsProps } from '../plugin'

export const image = (id: string): ImageBlock => ({
    type: 'image',
    image: id,
    mode: 'photo',
    brightness: 0,
    contrast: 0,
    width: 100,
    rotate: 0,
    invert: false,
    align: 'center'
})

const MODES: Array<{ value: ImageBlock['mode']; label: string; hint: string }> = [
    { value: 'photo', label: 'Photo', hint: 'Fine dots: the best for photos.' },
    { value: 'pattern', label: 'Halftone', hint: 'A regular pattern, like a newspaper picture.' },
    { value: 'ink', label: 'Ink', hint: 'Black or white only: logos, drawings, text.' }
]

const ImageControls: React.FC<ControlsProps<ImageBlock>> = ({ block, onChange, context }) => {
    const alive = useAlive()
    return (
    <>
        <div className='label-picture'>
            <img
                src={api.labels.imageUrl(block.image)}
                alt='The picture as it was added'
                style={{ transform: `rotate(${block.rotate}deg)` }}
            />
            <div className='label-picture-side'>
                <Tabs
                    label='How the picture is printed'
                    items={MODES.map((mode) => ({ value: mode.value, label: <span title={mode.hint}>{mode.label}</span> }))}
                    value={block.mode}
                    onChange={(mode) => onChange({ mode })}
                />
                <div className='row'>
                    <Button
                        size='sm'
                        icon='rotate'
                        onClick={() => onChange({ rotate: ((block.rotate + 90) % 360) as ImageBlock['rotate'] })}
                    >
                        Turn
                    </Button>
                    <Button
                        size='sm'
                        icon='upload'
                        busy={context.uploading}
                        onClick={async () => {
                            const id = await context.choosePicture()
                            if (id && alive.current) {
                                onChange({ image: id, rotate: 0 })
                            }
                        }}
                    >
                        Replace
                    </Button>
                </div>
            </div>
        </div>
        <div className='label-controls'>
            <Range
                name='Brightness'
                value={block.brightness}
                min={-80}
                max={80}
                onChange={(brightness) => onChange({ brightness })}
            />
            <Range
                name='Contrast'
                value={block.contrast}
                min={-80}
                max={80}
                onChange={(contrast) => onChange({ contrast })}
            />
            <Range
                name='Width'
                value={block.width}
                min={20}
                max={100}
                unit=' %'
                onChange={(width) => onChange({ width })}
            />
        </div>
    </>
)
}

export const imagePlugin: BlockPlugin<'image'> = {
    type: 'image',
    shape: image(''),
    label: 'Picture',
    icon: 'picture',
    inserts: [
        {
            key: 'image',
            label: 'Picture',
            icon: 'picture',
            // a picture is added with its file: no file, no block
            make: async (context) => {
                const id = await context.choosePicture()
                return id ? image(id) : undefined
            }
        }
    ],
    waitHeight: () => 120,
    Controls: ImageControls,
    invertLabel: 'Negative',
    // a picture as wide as the label has no side
    sided: (block) => block.width < 100
}
