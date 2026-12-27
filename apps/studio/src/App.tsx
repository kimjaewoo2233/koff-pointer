import { AxDrawer } from './components/AxDrawer';
import { PreviewStage } from './components/PreviewStage';
import { SessionDock } from './components/SessionDock';
import { SkinInspector } from './components/SkinInspector';
import { Toolbar } from './components/Toolbar';
import { useStudioController } from './hooks/useStudioController';

export default function App() {
  const studio = useStudioController();
  const { session, ax } = studio;

  return (
    <div className="flex min-h-screen flex-col text-[#0F172A] lg:h-screen lg:overflow-hidden">
      <Toolbar
        connected={studio.connected}
        status={studio.status}
        demoRunning={studio.demoRunning}
        onRunDemo={(multi) => void studio.runDemo(multi)}
      />

      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="relative flex min-w-0 flex-1 flex-col lg:min-h-0">
          <div className="relative h-[320px] shrink-0 lg:h-auto lg:min-h-0 lg:flex-1">
            <PreviewStage
              skin={session.activeSkin}
              sessionId={session.activeSession}
              onTargetClick={studio.moveRealCursor}
            />
          </div>

          {ax.open ? (
            <AxDrawer
              activeSession={session.activeSession}
              apps={ax.apps}
              selectedApp={ax.selectedApp}
              elements={ax.elements}
              loading={ax.loading}
              optMode={ax.optMode}
              optQuery={ax.optQuery}
              optResult={ax.optResult}
              view={ax.view}
              locks={ax.locks}
              onSelectApp={ax.setSelectedApp}
              onSetOptMode={ax.setOptMode}
              onSetOptQuery={ax.setOptQuery}
              onSetView={ax.setView}
              onRefreshApps={() => {
                void ax.loadApps();
                void ax.refreshLocks();
              }}
              onSnapshot={(mode) => void ax.runSnapshot(mode)}
              onToggleLock={() => void ax.toggleLock()}
              onBatchClickSample={() => void ax.runBatchClickSample()}
              onClickElement={(el) => void ax.clickElement(el)}
              onClose={() => ax.setOpen(false)}
            />
          ) : null}

          <SessionDock
            sessions={session.sessions}
            activeSession={session.activeSession}
            skins={session.skins}
            newSessionName={session.newSessionName}
            syncRealScreen={studio.syncRealScreen}
            axOpen={ax.open}
            onSelectSession={session.setActiveSession}
            onNewSessionNameChange={session.setNewSessionName}
            onAddSession={session.addSession}
            onHideSession={() => void session.hideSession()}
            onToggleSync={studio.setSyncRealScreen}
            onToggleAxDrawer={ax.toggleDrawer}
          />
        </div>

        <SkinInspector
          activeSession={session.activeSession}
          activeSkin={session.activeSkin}
          connected={studio.connected}
          onUpdateSkin={session.updateActiveSkin}
          onApplyPreset={session.applyPreset}
          onApplyNow={session.applySkinNow}
        />
      </main>

      {studio.toast ? (
        <div
          role="status"
          className="fixed left-1/2 top-14 z-50 -translate-x-1/2 border border-[#0F172A]/15 bg-white/95 px-3.5 py-2 text-[13px] font-medium text-[#0F172A] shadow-sm backdrop-blur-xl"
        >
          {studio.toast}
        </div>
      ) : null}
    </div>
  );
}
