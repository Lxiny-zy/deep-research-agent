import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Finding } from '../types'
import EvidencePanel from './EvidencePanel'

const sampleFinding: Finding = {
  statement: '方法 A 在 30dB 噪声下仍保持稳定重建',
  source_url: 'https://paper.test/study',
  evidence_quote: 'Method A preserves stable reconstruction at 30 dB SNR.',
  confidence: 0.92,
  verification: {
    status: 'verified',
    method: 'normalized_quote',
    source_content_hash: 'deadbeefcafebabe0123456789',
    source_title: 'Spectral Study 2025',
    reason: '',
    semantic_status: 'supported',
    semantic_confidence: 0.92,
    semantic_reason: '',
    claim_id: 'claim-1',
    consistency_status: 'clear',
    contradicts_claim_ids: [],
    contradiction_reason: '',
    corroboration_status: 'single_source',
    independent_source_count: 1,
    corroborates_claim_ids: [],
    corroboration_reason: '',
  },
}

describe('EvidencePanel portal transition focus handling', () => {
  it('keeps the panel open when clicking inside after portalTarget switches across breakpoints', () => {
    const railHost = document.createElement('div')
    document.body.appendChild(railHost)
    const onClose = vi.fn()
    const props = {
      id: 'evidence-panel',
      citation: 1,
      url: sampleFinding.source_url,
      findings: [sampleFinding],
      allFindings: [sampleFinding],
      onClose,
      sources: [{ n: 1, url: sampleFinding.source_url }],
      onSelect: vi.fn(),
    }

    try {
      const { rerender } = render(<EvidencePanel {...props} portalTarget={railHost} />)
      expect(railHost.querySelector('.evidence-drawer.is-inline-rail')).not.toBeNull()

      // 视口变窄：portalTarget 从右栏容器切到 null（回到 body 浮层）
      rerender(<EvidencePanel {...props} portalTarget={null} />)
      const overlayDrawer = document.querySelector('.evidence-overlay .evidence-drawer')
      expect(overlayDrawer).not.toBeNull()

      // 点击新挂载面板内部按钮不应被误判为外部点击
      const copyBtn = screen.getByRole('button', { name: '复制证据' })
      fireEvent.click(copyBtn)
      expect(onClose).not.toHaveBeenCalled()

      // 点击面板外部仍正常关闭
      const outside = document.createElement('div')
      document.body.appendChild(outside)
      try {
        fireEvent.click(outside)
        expect(onClose).toHaveBeenCalledTimes(1)
      } finally {
        outside.remove()
      }
    } finally {
      railHost.remove()
    }
  })
})
