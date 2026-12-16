import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  FLOW_DOMAINS,
  type FlowBlueprint,
  type FlowDomain,
  type FlowEdge,
  type FlowNode,
  type FlowNodeKind,
} from '@botworld/shared';
import {
  FLOW_BUILDER_BLOCK_CATALOG,
  ORDERED_FLOW_BLOCK_DESCRIPTORS,
  createFlowNodeForKind,
  wouldCreateCycle,
} from './puck-and-process-blocks.js';

export interface FlowBlueprintBuilderProps {
  initialBlueprint: FlowBlueprint;
  onSaveBlueprint: (bp: FlowBlueprint) => void;
  onCreateVariantB: (bp: FlowBlueprint) => void;
  onPublishShowroom: (bp: FlowBlueprint) => void;
  onClose?: () => void;
}

const DOMAIN_COLORS: Record<FlowDomain, { label: string; color: string; bg: string }> = {
  OPERATIONAL_PROCESS: {
    label: 'Operational Process SOP',
    color: '#22d3ee',
    bg: 'rgba(6, 182, 212, 0.16)',
  },
  SALES_FUNNEL: {
    label: 'Sales Funnel',
    color: '#34d399',
    bg: 'rgba(16, 185, 129, 0.16)',
  },
  HYBRID_VALUE_STREAM: {
    label: 'Hybrid Value Stream',
    color: '#c084fc',
    bg: 'rgba(139, 92, 246, 0.16)',
  },
};

/**
 * Unified visual Flow Blueprint Builder powering Sales Funnels (Puck-compatible `@semver`
 * blocks), Operational Process SOP DAGs, and Hybrid Value Streams inside a single canvas.
 */
export function FlowBlueprintBuilder({
  initialBlueprint,
  onSaveBlueprint,
  onCreateVariantB,
  onPublishShowroom,
  onClose,
}: FlowBlueprintBuilderProps): React.JSX.Element {
  const [domain, setDomain] = useState<FlowDomain>(initialBlueprint.domain);
  const [title, setTitle] = useState<string>(initialBlueprint.title);
  const [slug, setSlug] = useState<string>(initialBlueprint.slug);
  const [semver, setSemver] = useState<string>(initialBlueprint.semver);
  const [slaTargetMs, setSlaTargetMs] = useState<number>(
    initialBlueprint.slaTargetMs ?? 86_400_000,
  );
  const [nodes, setNodes] = useState<FlowNode[]>(() => [...initialBlueprint.nodes]);
  const [edges, setEdges] = useState<FlowEdge[]>(() => [...initialBlueprint.edges]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    () => initialBlueprint.nodes[0]?.id ?? null,
  );
  const [edgeFromId, setEdgeFromId] = useState<string>(
    () => initialBlueprint.nodes[0]?.id ?? '',
  );
  const [edgeToId, setEdgeToId] = useState<string>(
    () => initialBlueprint.nodes[1]?.id ?? initialBlueprint.nodes[0]?.id ?? '',
  );
  const [dagError, setDagError] = useState<string | null>(null);

  const domainSelectId = useId();
  const titleInputId = useId();
  const slugInputId = useId();
  const semverInputId = useId();
  const slaInputId = useId();
  const edgeFromSelectId = useId();
  const edgeToSelectId = useId();

  useEffect(() => {
    setDomain(initialBlueprint.domain);
    setTitle(initialBlueprint.title);
    setSlug(initialBlueprint.slug);
    setSemver(initialBlueprint.semver);
    setSlaTargetMs(initialBlueprint.slaTargetMs ?? 86_400_000);
    setNodes([...initialBlueprint.nodes]);
    setEdges([...initialBlueprint.edges]);
    setSelectedNodeId(initialBlueprint.nodes[0]?.id ?? null);
    setEdgeFromId(initialBlueprint.nodes[0]?.id ?? '');
    setEdgeToId(initialBlueprint.nodes[1]?.id ?? initialBlueprint.nodes[0]?.id ?? '');
    setDagError(null);
  }, [initialBlueprint.id, initialBlueprint.semver]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? nodes[0] ?? null,
    [nodes, selectedNodeId],
  );

  const buildSnapshot = (
    statusOverride?: FlowBlueprint['status'],
  ): FlowBlueprint => ({
    ...initialBlueprint,
    domain,
    title: title.trim() || initialBlueprint.title,
    slug: slug.trim() || initialBlueprint.slug,
    semver: /^\d+\.\d+\.\d+$/.test(semver.trim()) ? semver.trim() : initialBlueprint.semver,
    ...(Number.isFinite(slaTargetMs) && slaTargetMs > 0
      ? { slaTargetMs: Math.round(slaTargetMs) }
      : {}),
    nodes,
    edges,
    status: statusOverride ?? initialBlueprint.status,
    updatedAtMs: Date.now(),
  });

  const handleAddBlock = (kind: FlowNodeKind): void => {
    const newNode = createFlowNodeForKind(kind, nodes);
    const prevLast = nodes[nodes.length - 1];
    const nextNodes = [...nodes, newNode];
    let nextEdges = edges;

    if (prevLast && !wouldCreateCycle(nextNodes, edges, prevLast.id, newNode.id)) {
      nextEdges = [...edges, { fromNodeId: prevLast.id, toNodeId: newNode.id }];
    }

    setNodes(nextNodes);
    setEdges(nextEdges);
    setSelectedNodeId(newNode.id);
    if (prevLast) {
      setEdgeFromId(prevLast.id);
    }
    setEdgeToId(newNode.id);
    setDagError(null);
  };

  const handleRemoveNode = (nodeId: string): void => {
    const nextNodes = nodes.filter((n) => n.id !== nodeId);
    const nextEdges = edges.filter(
      (e) => e.fromNodeId !== nodeId && e.toNodeId !== nodeId,
    );
    setNodes(nextNodes);
    setEdges(nextEdges);
    if (selectedNodeId === nodeId) {
      setSelectedNodeId(nextNodes[0]?.id ?? null);
    }
    if (edgeFromId === nodeId || !nextNodes.some((n) => n.id === edgeFromId)) {
      setEdgeFromId(nextNodes[0]?.id ?? '');
    }
    if (edgeToId === nodeId || !nextNodes.some((n) => n.id === edgeToId)) {
      setEdgeToId(nextNodes[1]?.id ?? nextNodes[0]?.id ?? '');
    }
    setDagError(null);
  };

  const handleAddEdge = (): void => {
    if (!edgeFromId || !edgeToId) {
      return;
    }
    if (edgeFromId === edgeToId) {
      setDagError('Blocked self-loop: a stage cannot link to itself.');
      return;
    }
    const alreadyExists = edges.some(
      (e) => e.fromNodeId === edgeFromId && e.toNodeId === edgeToId,
    );
    if (alreadyExists) {
      setDagError(`Edge ${edgeFromId} -> ${edgeToId} already exists.`);
      return;
    }
    if (wouldCreateCycle(nodes, edges, edgeFromId, edgeToId)) {
      setDagError(`Blocked cycle: linking ${edgeFromId} -> ${edgeToId} would create a DAG cycle.`);
      return;
    }
    setEdges((prev) => [...prev, { fromNodeId: edgeFromId, toNodeId: edgeToId }]);
    setDagError(null);
  };

  const handleRemoveEdge = (fromNodeId: string, toNodeId: string): void => {
    setEdges((prev) =>
      prev.filter((e) => !(e.fromNodeId === fromNodeId && e.toNodeId === toNodeId)),
    );
    setDagError(null);
  };

  const updateSelectedNodeLabel = (nextLabel: string): void => {
    if (!selectedNode) return;
    setNodes((prev) =>
      prev.map((n) => (n.id === selectedNode.id ? { ...n, label: nextLabel } : n)),
    );
  };

  const updateSelectedNodeProp = (key: string, value: unknown): void => {
    if (!selectedNode) return;
    setNodes((prev) =>
      prev.map((n) =>
        n.id === selectedNode.id
          ? { ...n, props: { ...n.props, [key]: value } }
          : n,
      ),
    );
  };

  const domainMeta = DOMAIN_COLORS[domain];
  const funnelBlocks = ORDERED_FLOW_BLOCK_DESCRIPTORS.filter((b) => b.category === 'FUNNEL');
  const sopBlocks = ORDERED_FLOW_BLOCK_DESCRIPTORS.filter((b) => b.category === 'OPERATIONAL');
  const selectedDescriptor = selectedNode
    ? FLOW_BUILDER_BLOCK_CATALOG[selectedNode.kind]
    : null;

  return (
    <section
      aria-label="Unified Flow Blueprint Builder"
      data-testid="flow-blueprint-builder"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        backgroundColor: '#0b1224',
        color: '#f8fafc',
        borderRadius: 14,
        border: '1px solid rgba(56, 189, 248, 0.28)',
        padding: 16,
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
      }}
    >
      {/* Top Blueprint Header & Metadata */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 12,
          flexWrap: 'wrap',
          borderBottom: '1px solid rgba(148, 163, 184, 0.2)',
          paddingBottom: 12,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.07em',
                padding: '2px 8px',
                borderRadius: 999,
                backgroundColor: domainMeta.bg,
                color: domainMeta.color,
                border: `1px solid ${domainMeta.color}66`,
              }}
            >
              {domainMeta.label}
            </span>
            <span style={{ fontSize: 11, color: '#94a3b8', fontFamily: 'ui-monospace, monospace' }}>
              {initialBlueprint.id} • v{semver}
            </span>
          </div>
          <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
            Unified FlowBlueprint Studio
          </h2>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => onSaveBlueprint(buildSnapshot())}
            style={{
              padding: '7px 12px',
              borderRadius: 8,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              backgroundColor: 'rgba(56, 189, 248, 0.2)',
              color: '#7dd3fc',
              border: '1px solid rgba(56, 189, 248, 0.45)',
            }}
          >
            Save Blueprint
          </button>
          <button
            type="button"
            onClick={() => onCreateVariantB(buildSnapshot())}
            style={{
              padding: '7px 12px',
              borderRadius: 8,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              backgroundColor: 'rgba(139, 92, 246, 0.2)',
              color: '#d8b4fe',
              border: '1px solid rgba(139, 92, 246, 0.45)',
            }}
          >
            Clone as Variant B
          </button>
          <button
            type="button"
            onClick={() => onPublishShowroom(buildSnapshot('PUBLISHED'))}
            style={{
              padding: '7px 12px',
              borderRadius: 8,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              backgroundColor: 'rgba(16, 185, 129, 0.2)',
              color: '#6ee7b7',
              border: '1px solid rgba(16, 185, 129, 0.45)',
            }}
          >
            Publish to Blueprint Boulevard
          </button>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '7px 11px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                backgroundColor: 'rgba(148, 163, 184, 0.14)',
                color: '#cbd5e1',
                border: '1px solid rgba(148, 163, 184, 0.3)',
              }}
            >
              Close
            </button>
          ) : null}
        </div>
      </div>

      {/* Blueprint Properties Row */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
          gap: 10,
        }}
      >
        <label htmlFor={domainSelectId} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
          Blueprint Domain
          <select
            id={domainSelectId}
            value={domain}
            onChange={(e) => setDomain(e.target.value as FlowDomain)}
            style={{
              padding: '6px 9px',
              borderRadius: 7,
              border: '1px solid rgba(148, 163, 184, 0.3)',
              backgroundColor: '#020617',
              color: '#f8fafc',
              fontSize: 12,
            }}
          >
            {FLOW_DOMAINS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>

        <label htmlFor={titleInputId} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
          Blueprint Title
          <input
            id={titleInputId}
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            style={{
              padding: '6px 9px',
              borderRadius: 7,
              border: '1px solid rgba(148, 163, 184, 0.3)',
              backgroundColor: '#020617',
              color: '#f8fafc',
              fontSize: 12,
            }}
          />
        </label>

        <label htmlFor={slugInputId} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
          Blueprint Slug
          <input
            id={slugInputId}
            type="text"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            style={{
              padding: '6px 9px',
              borderRadius: 7,
              border: '1px solid rgba(148, 163, 184, 0.3)',
              backgroundColor: '#020617',
              color: '#f8fafc',
              fontSize: 12,
            }}
          />
        </label>

        <label htmlFor={semverInputId} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
          Version (Semver)
          <input
            id={semverInputId}
            type="text"
            value={semver}
            onChange={(e) => setSemver(e.target.value)}
            style={{
              padding: '6px 9px',
              borderRadius: 7,
              border: '1px solid rgba(148, 163, 184, 0.3)',
              backgroundColor: '#020617',
              color: '#f8fafc',
              fontSize: 12,
            }}
          />
        </label>

        <label htmlFor={slaInputId} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
          SLA Target (ms)
          <input
            id={slaInputId}
            type="number"
            min={1000}
            step={1000}
            value={slaTargetMs}
            onChange={(e) => setSlaTargetMs(Number(e.target.value))}
            style={{
              padding: '6px 9px',
              borderRadius: 7,
              border: '1px solid rgba(148, 163, 184, 0.3)',
              backgroundColor: '#020617',
              color: '#f8fafc',
              fontSize: 12,
            }}
          />
        </label>
      </div>

      {/* Unified 3-Column Builder Grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(220px, 1fr) minmax(280px, 1.4fr) minmax(240px, 1fr)',
          gap: 12,
          alignItems: 'start',
        }}
      >
        {/* Column 1: Puck Funnel + Operational SOP Block Palette */}
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            backgroundColor: '#0f172a',
            border: '1px solid rgba(148, 163, 184, 0.2)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', color: '#34d399' }}>
            Sales Funnel Puck Blocks
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {funnelBlocks.map((block) => (
              <button
                key={block.kind}
                type="button"
                onClick={() => handleAddBlock(block.kind)}
                style={{
                  textAlign: 'left',
                  padding: '7px 10px',
                  borderRadius: 7,
                  cursor: 'pointer',
                  backgroundColor: 'rgba(16, 185, 129, 0.12)',
                  color: '#a7f3d0',
                  border: '1px solid rgba(16, 185, 129, 0.35)',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {block.addButtonLabel}
                <div style={{ fontSize: 10, color: '#94a3b8', fontWeight: 400 }}>
                  {block.blockType}
                </div>
              </button>
            ))}
          </div>

          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', color: '#22d3ee', marginTop: 4 }}>
            Operational SOP Stages
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {sopBlocks.map((block) => (
              <button
                key={block.kind}
                type="button"
                onClick={() => handleAddBlock(block.kind)}
                style={{
                  textAlign: 'left',
                  padding: '7px 10px',
                  borderRadius: 7,
                  cursor: 'pointer',
                  backgroundColor: 'rgba(6, 182, 212, 0.12)',
                  color: '#a5f3fc',
                  border: '1px solid rgba(6, 182, 212, 0.35)',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {block.addButtonLabel}
                <div style={{ fontSize: 10, color: '#94a3b8', fontWeight: 400 }}>
                  {block.blockType}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Column 2: Visual DAG Stage Rail + Acyclic Edge Linker */}
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            backgroundColor: '#0f172a',
            border: '1px solid rgba(148, 163, 184, 0.2)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', color: '#94a3b8' }}>
              Visual Stage DAG ({nodes.length} nodes • {edges.length} edges)
            </span>
          </div>

          {nodes.length === 0 ? (
            <div style={{ padding: 14, fontSize: 12, color: '#64748b', textAlign: 'center' }}>
              Add a Puck funnel or SOP stage block from the palette.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {nodes.map((node, idx) => {
                const isSelected = selectedNode?.id === node.id;
                const outgoing = edges.filter((e) => e.fromNodeId === node.id);
                return (
                  <div
                    key={node.id}
                    data-testid={`flow-node-${node.id}`}
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      backgroundColor: isSelected
                        ? 'rgba(56, 189, 248, 0.14)'
                        : 'rgba(30, 41, 59, 0.55)',
                      border: isSelected
                        ? '1px solid rgba(56, 189, 248, 0.5)'
                        : '1px solid rgba(148, 163, 184, 0.2)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <button
                        type="button"
                        onClick={() => setSelectedNodeId(node.id)}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          padding: 0,
                          color: '#f8fafc',
                          cursor: 'pointer',
                          textAlign: 'left',
                          fontWeight: 600,
                          fontSize: 13,
                        }}
                      >
                        {idx + 1}. {node.label}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveNode(node.id)}
                        aria-label={`Remove ${node.id}`}
                        style={{
                          background: 'rgba(239, 68, 68, 0.14)',
                          border: '1px solid rgba(239, 68, 68, 0.35)',
                          borderRadius: 5,
                          color: '#fca5a5',
                          fontSize: 10,
                          padding: '2px 6px',
                          cursor: 'pointer',
                        }}
                      >
                        Remove
                      </button>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#94a3b8', fontFamily: 'ui-monospace, monospace' }}>
                      <span>{node.id} • {node.kind}</span>
                      <span>{node.blockType}</span>
                    </div>
                    {outgoing.length > 0 ? (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {outgoing.map((edge) => (
                          <button
                            key={`${edge.fromNodeId}->${edge.toNodeId}`}
                            type="button"
                            onClick={() => handleRemoveEdge(edge.fromNodeId, edge.toNodeId)}
                            title="Click to unlink edge"
                            style={{
                              fontSize: 10,
                              padding: '2px 7px',
                              borderRadius: 999,
                              backgroundColor: 'rgba(56, 189, 248, 0.14)',
                              color: '#7dd3fc',
                              border: '1px solid rgba(56, 189, 248, 0.35)',
                              cursor: 'pointer',
                            }}
                          >
                            {edge.fromNodeId} {'\u2192'} {edge.toNodeId} ×
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}

          {/* Acyclic Edge Linker */}
          <div
            style={{
              padding: 10,
              borderRadius: 8,
              backgroundColor: 'rgba(2, 6, 23, 0.65)',
              border: '1px solid rgba(148, 163, 184, 0.2)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ fontSize: 11, fontWeight: 600, color: '#cbd5e1' }}>
              Connect Acyclic DAG Stage Edge
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <label htmlFor={edgeFromSelectId} style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10, color: '#94a3b8' }}>
                Edge From
                <select
                  id={edgeFromSelectId}
                  value={edgeFromId}
                  onChange={(e) => setEdgeFromId(e.target.value)}
                  style={{
                    padding: '4px 7px',
                    borderRadius: 6,
                    backgroundColor: '#0f172a',
                    color: '#f8fafc',
                    border: '1px solid rgba(148, 163, 184, 0.3)',
                    fontSize: 11,
                  }}
                >
                  {nodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.id} ({n.label})
                    </option>
                  ))}
                </select>
              </label>

              <label htmlFor={edgeToSelectId} style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10, color: '#94a3b8' }}>
                Edge To
                <select
                  id={edgeToSelectId}
                  value={edgeToId}
                  onChange={(e) => setEdgeToId(e.target.value)}
                  style={{
                    padding: '4px 7px',
                    borderRadius: 6,
                    backgroundColor: '#0f172a',
                    color: '#f8fafc',
                    border: '1px solid rgba(148, 163, 184, 0.3)',
                    fontSize: 11,
                  }}
                >
                  {nodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.id} ({n.label})
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                onClick={handleAddEdge}
                style={{
                  padding: '5px 10px',
                  borderRadius: 6,
                  backgroundColor: 'rgba(56, 189, 248, 0.2)',
                  color: '#7dd3fc',
                  border: '1px solid rgba(56, 189, 248, 0.4)',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Link Stage
              </button>
            </div>
            {dagError ? (
              <div
                role="alert"
                style={{
                  fontSize: 11,
                  color: '#fca5a5',
                  padding: '5px 8px',
                  borderRadius: 6,
                  backgroundColor: 'rgba(239, 68, 68, 0.16)',
                  border: '1px solid rgba(239, 68, 68, 0.4)',
                }}
              >
                {dagError}
              </div>
            ) : null}
          </div>
        </div>

        {/* Column 3: Puck-Compatible @semver Block Inspector */}
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            backgroundColor: '#0f172a',
            border: '1px solid rgba(148, 163, 184, 0.2)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', color: '#94a3b8' }}>
            Block Prop Inspector
          </div>

          {!selectedNode || !selectedDescriptor ? (
            <div style={{ fontSize: 12, color: '#64748b' }}>
              Select a stage node to edit its Puck / SOP properties.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 12, color: '#7dd3fc', fontFamily: 'ui-monospace, monospace' }}>
                {selectedNode.blockType}
              </div>
              <div style={{ fontSize: 11, color: '#94a3b8', lineHeight: 1.4 }}>
                {selectedDescriptor.description}
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#cbd5e1' }}>
                Stage Label
                <input
                  type="text"
                  value={selectedNode.label}
                  onChange={(e) => updateSelectedNodeLabel(e.target.value)}
                  style={{
                    padding: '6px 9px',
                    borderRadius: 6,
                    border: '1px solid rgba(148, 163, 184, 0.3)',
                    backgroundColor: '#020617',
                    color: '#f8fafc',
                    fontSize: 12,
                  }}
                />
              </label>

              {selectedDescriptor.fields.map((field) => {
                const rawVal = selectedNode.props[field.key];
                const strVal = rawVal !== undefined ? String(rawVal) : '';

                if (field.type === 'select' && field.options) {
                  return (
                    <label
                      key={field.key}
                      style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#cbd5e1' }}
                    >
                      {field.label}
                      <select
                        value={strVal || field.options[0]}
                        onChange={(e) => updateSelectedNodeProp(field.key, e.target.value)}
                        style={{
                          padding: '6px 9px',
                          borderRadius: 6,
                          border: '1px solid rgba(148, 163, 184, 0.3)',
                          backgroundColor: '#020617',
                          color: '#f8fafc',
                          fontSize: 12,
                        }}
                      >
                        {field.options.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                }

                return (
                  <label
                    key={field.key}
                    style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#cbd5e1' }}
                  >
                    {field.label}
                    <input
                      type={field.type === 'number' ? 'number' : 'text'}
                      value={strVal}
                      onChange={(e) =>
                        updateSelectedNodeProp(
                          field.key,
                          field.type === 'number' ? Number(e.target.value) : e.target.value,
                        )
                      }
                      style={{
                        padding: '6px 9px',
                        borderRadius: 6,
                        border: '1px solid rgba(148, 163, 184, 0.3)',
                        backgroundColor: '#020617',
                        color: '#f8fafc',
                        fontSize: 12,
                      }}
                    />
                  </label>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
