/** The hub's mark: a handheld with a signal, on an ink square. The same drawing as public/icon.svg. */
export const Logo = ({ size = 30 }: { size?: number }) => (
    <svg
        className='logo'
        width={size}
        height={size}
        viewBox='0 0 64 64'
        aria-hidden
    >
        <rect
            width='64'
            height='64'
            rx='14'
            fill='var(--ink)'
        />
        <g
            fill='none'
            stroke='var(--on-ink)'
            strokeWidth='4'
            strokeLinecap='round'
            strokeLinejoin='round'
        >
            <rect
                x='13'
                y='18'
                width='38'
                height='22'
                rx='3'
            />
            <path d='M13 48h38M21 27l6 4-6 4M32 35h8' />
        </g>
    </svg>
)
