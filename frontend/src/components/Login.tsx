import React, { useState } from 'react'

import { api } from '../lib/api'
import { Icon } from './Icon'
import { Logo } from './Logo'
import { Button, Field } from './ui'

/** The password field with a show / hide button; also used by the Console page. */
export const PasswordForm: React.FC<{ onLogin: () => void; submit?: string }> = ({ onLogin, submit = 'Sign in' }) => {
    const [password, setPassword] = useState('')
    const [shown, setShown] = useState(false)
    const [error, setError] = useState<string>()
    const [busy, setBusy] = useState(false)

    const send = async (event: React.FormEvent) => {
        event.preventDefault()
        setBusy(true)
        setError(undefined)
        try {
            await api.login(password)
            onLogin()
        } catch (e) {
            setError((e as Error).message)
        } finally {
            setBusy(false)
        }
    }

    return (
        <form
            className='stack'
            onSubmit={send}
        >
            <Field label='Password'>
                <span className='input-with-action'>
                    <input
                        type={shown ? 'text' : 'password'}
                        autoFocus
                        autoComplete='current-password'
                        aria-invalid={!!error}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                    />
                    <Button
                        variant='ghost'
                        className='input-action'
                        aria-label={shown ? 'Hide password' : 'Show password'}
                        onClick={() => setShown(!shown)}
                    >
                        <Icon name={shown ? 'eyeOff' : 'eye'} />
                    </Button>
                </span>
            </Field>
            {error && (
                <div
                    className='login-notice'
                    role='alert'
                >
                    <Icon name='alert' />
                    {error}
                </div>
            )}
            <Button
                type='submit'
                variant='primary'
                className='login-submit'
                busy={busy}
                disabled={!password}
            >
                {busy ? 'Checking…' : submit}
            </Button>
        </form>
    )
}

export const Login: React.FC<{ onLogin: () => void }> = ({ onLogin }) => (
    <main className='login'>
        <div className='login-card'>
            <div className='login-brand'>
                <Logo size={56} />
                <h1>uConsole Hub</h1>
            </div>
            <p className='login-sub'>Sign in to control the device.</p>
            <PasswordForm onLogin={onLogin} />
            <p className='login-foot'>The password was set when the hub was installed.</p>
        </div>
    </main>
)
