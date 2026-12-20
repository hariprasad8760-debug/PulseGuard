import React from 'react';
import { Shield, Lock, Eye, Cpu } from 'lucide-react';

export default function Footer({ currentUser = null, onNavigate }) {
  return (
    <footer className="bg-slate-900 dark:bg-slate-950 text-slate-400 mt-auto border-t border-slate-800 dark:border-slate-900 transition-colors duration-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
          {/* Brand */}
          <div className="space-y-3">
            <div className="flex items-center space-x-2">
              <div className="w-8 h-8 rounded-lg bg-deepsea-800 flex items-center justify-center">
                <Shield className="w-4 h-4 text-sky-400" />
              </div>
              <span className="text-white font-bold text-lg">PulseGuard AI</span>
            </div>
            <p className="text-sm leading-relaxed">
              A secure real-time video communication platform being developed with AI-powered liveness and deepfake analysis capabilities.
            </p>
            <div className="flex items-center space-x-2 text-xs text-slate-500">
              <Lock className="w-3 h-3" />
              <span>WebRTC Peer-to-Peer Communication</span>
            </div>
          </div>

          {/* Platform */}
          <div className="space-y-3">
            <h4 className="text-white font-semibold text-sm uppercase tracking-wider">Platform</h4>
            <ul className="space-y-2 text-sm">
              <li>
                <button 
                  onClick={() => onNavigate && onNavigate('home')} 
                  className="hover:text-white transition-colors cursor-pointer text-left"
                >
                  Real-Time Video Calling
                </button>
              </li>
              <li>
                <button 
                  onClick={() => onNavigate && onNavigate(currentUser ? 'dashboard' : 'login')} 
                  className="text-sky-400 hover:text-sky-300 transition-colors cursor-pointer text-left font-medium"
                >
                  {currentUser ? 'Security Dashboard' : 'Sign In / Register'}
                </button>
              </li>
              <li className="flex items-center space-x-1.5">
                <span>rPPG Pulse &amp; Deepfake CNN</span>
                <span className="text-[10px] bg-emerald-950/90 text-emerald-400 px-1.5 py-0.5 rounded border border-emerald-800/60 font-medium">Active</span>
              </li>
              <li className="flex items-center space-x-1.5">
                <span>Lip Movement &amp; A/V Sync</span>
                <span className="text-[10px] bg-emerald-950/90 text-emerald-400 px-1.5 py-0.5 rounded border border-emerald-800/60 font-medium">Active</span>
              </li>
              <li className="flex items-center space-x-1.5">
                <span>Temporal &amp; Head Review</span>
                <span className="text-[10px] bg-emerald-950/90 text-emerald-400 px-1.5 py-0.5 rounded border border-emerald-800/60 font-medium">Active</span>
              </li>
            </ul>
          </div>

          {/* Privacy Notice */}
          <div className="space-y-3">
            <h4 className="text-white font-semibold text-sm uppercase tracking-wider">Privacy First</h4>
            <p className="text-sm leading-relaxed">
              PulseGuard AI is designed to analyze only the information required for security verification. AI analysis features will be activated according to configured privacy and consent settings.
            </p>
            <div className="flex items-center space-x-2 text-xs">
              <Eye className="w-3 h-3 text-sky-500" />
              <span>AI analysis features are under development and not yet active.</span>
            </div>
          </div>
        </div>

        <div className="border-t border-slate-800 dark:border-slate-900 mt-8 pt-6 flex flex-col sm:flex-row items-center justify-between space-y-3 sm:space-y-0">
          <p className="text-xs text-slate-600 dark:text-slate-500">
            © {new Date().getFullYear()} PulseGuard AI — Academic Research Platform
          </p>
          <div className="flex items-center space-x-1 text-xs text-slate-600 dark:text-slate-500">
            <Cpu className="w-3 h-3" />
            <span>WebRTC + Socket.IO + React</span>
          </div>
        </div>
      </div>
    </footer>
  );
}
