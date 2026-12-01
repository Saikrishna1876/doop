//! Pause the native Chromium view while AppKit reports no visible part of the window.

use std::cell::RefCell;
use std::ptr::NonNull;

use block2::RcBlock;
use cef::{ImplBrowser, ImplBrowserHost};
use objc2::rc::Retained;
use objc2::runtime::{NSObjectProtocol, ProtocolObject};
use objc2_app_kit::{
    NSView, NSWindow, NSWindowDidChangeOcclusionStateNotification, NSWindowOcclusionState,
};
use objc2_foundation::{NSNotification, NSNotificationCenter};
use tauri::{WebviewWindow, WindowEvent};

use crate::ShellRuntime;

thread_local! {
    // Doop has one native window. AppKit owns the block until we remove this token.
    static OCCLUSION_OBSERVER: RefCell<Option<Retained<ProtocolObject<dyn NSObjectProtocol>>>> =
        const { RefCell::new(None) };
}

pub fn observe(window: &WebviewWindow<ShellRuntime>) {
    let Ok(ns_window) = window.ns_window() else {
        return;
    };
    // SAFETY: Called in setup on the main thread while Tauri owns this window.
    let Some(ns_window) = (unsafe { ns_window.cast::<NSWindow>().as_ref() }) else {
        return;
    };
    let webview = window.clone();
    let on_occlusion = RcBlock::new(move |_: NonNull<NSNotification>| sync_visibility(&webview));
    // SAFETY: AppKit posts this notification on the main thread. The block
    // owns a thread-safe Tauri handle and accesses AppKit through with_webview.
    let observer = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSWindowDidChangeOcclusionStateNotification),
            Some(ns_window),
            None,
            &on_occlusion,
        )
    };
    OCCLUSION_OBSERVER.set(Some(observer));
    window.on_window_event(|event| {
        if matches!(event, WindowEvent::Destroyed) {
            if let Some(observer) = OCCLUSION_OBSERVER.take() {
                // SAFETY: This token was registered on the default notification center.
                unsafe {
                    NSNotificationCenter::defaultCenter().removeObserver((*observer).as_ref())
                };
            }
        }
    });
    sync_visibility(window);
}

fn sync_visibility(window: &WebviewWindow<ShellRuntime>) {
    let _ = window.with_webview(|webview| {
        let Some(host) = webview
            .downcast_ref::<tauri_runtime_cef::Webview>()
            .and_then(|webview| webview.browser().host())
        else {
            return;
        };
        // SAFETY: For the windowed CEF browser, this is its NSView. CEF runs
        // the callback on the main thread and owns the view during the call.
        let Some(view) = (unsafe { host.window_handle().cast::<NSView>().as_ref() }) else {
            return;
        };
        let Some(window) = view.window() else {
            return;
        };
        let hidden = !window
            .occlusionState()
            .contains(NSWindowOcclusionState::Visible);
        if view.isHidden() != hidden {
            // Chromium observes AppKit view hiding, including on ancestors,
            // and throttles the hidden page without freezing its JavaScript.
            view.setHidden(hidden);
        }
    });
}
