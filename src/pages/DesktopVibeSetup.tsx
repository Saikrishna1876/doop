import { navigate } from '../lib/navigate'
import { ConnectModal } from '../components/ConnectModal'
import { Button } from '../components/ui/button'
import { AuthCard, AuthCardText, AuthScreen } from '../components/ui/screen'
import { parseVibeSetup } from '../lib/vibeConnection'
import { useT } from '../lib/i18n'

export function DesktopVibeSetup() {
  const t = useT()
  const request = parseVibeSetup(location.search, location.origin)
  if (!request) {
    return (
      <AuthScreen>
        <AuthCard title={t('connect.vibeSetupTitle')}>
          <AuthCardText>{t('connect.vibeSetupBody')}</AuthCardText>
          <Button className="self-start" onClick={() => navigate('/')}>
            {t('connect.backToDoop')}
          </Button>
        </AuthCard>
      </AuthScreen>
    )
  }
  return (
    <ConnectModal
      initialAgent="vibe"
      showAgentStatus={false}
      canvasId={request.canvasId}
      onClose={() => navigate(request.canvasId ? `/c/${request.canvasId}` : '/')}
    />
  )
}
