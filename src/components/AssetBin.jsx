// src/components/AssetBin.jsx
// Media Bin — thumbnail grid, lightbox preview, Synchro-Vox puppet slot tagging

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { PUPPET_SLOTS, getSlotsForMode } from '../hooks/usePuppetEngine';
import { GOOGLE_FLOW_SYNCRO_VOX_URL } from '../constants/urls';

// All supported media types the bin can load
const MEDIA_ACCEPT = [
  // Images
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml',
  // Video
  'video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska',
  // Extensions as fallback (some browsers need these)
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif',
  '.mp4', '.webm', '.mov', '.mkv',
].join(',');

// Lightweight lazy loader: unmounts off-screen <video> thumbnails & releases hardware decoders (6 GB VRAM safe)
function LazyAssetThumbnail({ asset, isVideo }) {
  const [isVisible, setIsVisible] = useState(false);
  const containerRef = useRef(null);
  const videoRef = useRef(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setIsVisible(true);
      return;
    }
    const obs = new IntersectionObserver(
      ([entry]) => {
        if (isVideo) {
          // For videos, mount ONLY while near viewport so hardware decoders are freed when scrolled away
          setIsVisible(entry.isIntersecting);
        } else if (entry.isIntersecting) {
          setIsVisible(true);
          obs.disconnect();
        }
      },
      { rootMargin: isVideo ? '180px' : '300px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [isVideo]);

  useEffect(() => {
    if (!isVideo) return;
    const v = videoRef.current;
    return () => {
      if (v) {
        try {
          v.pause();
          v.removeAttribute('src');
          v.load();
        } catch (_) {}
      }
    };
  }, [isVideo, isVisible, asset.url]);

  return (
    <div ref={containerRef} style={{ width: '100%', height: '100%', position: 'relative' }}>
      {isVisible ? (
        isVideo ? (
          <video
            ref={videoRef}
            src={asset.url}
            muted
            playsInline
            preload="metadata"
            style={{ width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }}
          />
        ) : (
          <img
            src={asset.url}
            alt={asset.name}
            loading="lazy"
            decoding="async"
            draggable={false}
            style={{ width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }}
          />
        )
      ) : (
        <div style={{
          width: '100%',
          height: '100%',
          backgroundColor: 'var(--bg-secondary)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}>
          <span style={{ fontSize: 10, color: 'var(--text-dim)', opacity: 0.35 }}>
            {isVideo ? '🎬' : '🖼'}
          </span>
        </div>
      )}
    </div>
  );
}

export function AssetBin({
  assets = [],
  currentTrack = null,
  currentTrackTitle = '',
  playlist = [],
  onOpenStudio = null,
  onAddAssets = () => {},
  onRemoveAsset = () => {},
  onClearAll = () => {},
  onSetAssetFolder = () => {},
  onRestoreDemos = null,
  selectedAssetIndex = 0,
  onSelectAsset = () => {},
  puppetSlots = {},
  setPuppetSlots = () => {},
  puppetMode = '2',
  setPuppetMode = () => {},
  puppetEnabled = true,
  setPuppetEnabled = () => {},
  puppetDisplayMode = 'overlay',
  setPuppetDisplayMode = () => {},
  puppetMask = {},
  setPuppetMask = () => {},
  activeSlot,
  isPlaying = false,
  onReorderAssets = () => {},
  onDuplicateAsset = () => {},
  onRenameAsset = () => {},
  onAddToTimeline = () => {},
  onAutoChoreograph = () => {},
}) {
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameText, setRenameText] = useState('');
  const [dragOverIndex, setDragOverIndex] = useState(null);
  const [lightboxIndex, setLightboxIndex] = useState(null);
  const [isMaskPanelOpen, setIsMaskPanelOpen] = useState(false);

  // Dynamic User Folders state
  const [userFolders, setUserFolders] = useState(() => {
    try {
      const saved = localStorage.getItem('kineticut_user_folders');
      return saved ? JSON.parse(saved) : [];
    } catch (_) {
      return [];
    }
  });
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const folderInputRef = useRef(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    try {
      localStorage.setItem('kineticut_user_folders', JSON.stringify(userFolders));
    } catch (_) {}
  }, [userFolders]);

  const allFolders = useMemo(() => {
    const fromAssets = assets.map((a) => a.folder).filter(Boolean);
    return Array.from(new Set([...userFolders, ...fromAssets]));
  }, [userFolders, assets]);

  const folderCounts = useMemo(() => {
    const map = {};
    allFolders.forEach((f) => { map[f] = 0; });
    assets.forEach((a) => {
      if (a.folder && map[a.folder] !== undefined) {
        map[a.folder]++;
      }
    });
    return map;
  }, [allFolders, assets]);

  const handleCreateFolder = () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) {
      setIsCreatingFolder(false);
      return;
    }
    if (!userFolders.includes(trimmed)) {
      setUserFolders((prev) => [...prev, trimmed]);
    }
    setActiveCategory(trimmed);
    setNewFolderName('');
    setIsCreatingFolder(false);
  };

  const handleDeleteFolder = (folderName) => {
    if (window.confirm(`Delete folder "${folderName}"? Assets inside will remain in your bin.`)) {
      setUserFolders((prev) => prev.filter((f) => f !== folderName));
      assets.forEach((a) => {
        if (a.folder === folderName) {
          onSetAssetFolder(a.id, null);
        }
      });
      if (activeCategory === folderName) {
        setActiveCategory('ALL');
      }
    }
  };

  // Category filter and live search
  const [activeCategory, setActiveCategory] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const currentKeyword = useMemo(() => {
    if (!currentTrack && !currentTrackTitle) return null;
    const id = (currentTrack?.id || '').toLowerCase();
    const url = (currentTrack?.url || '').toLowerCase();
    const t = (currentTrackTitle || currentTrack?.title || '').toLowerCase();
    if (id.includes('radiator') || url.includes('radiator') || t.includes('radiator')) return 'radiator';
    if (id.includes('thelema') || url.includes('thelema') || t.includes('thelema')) return 'thelema-mountain';
    if (id.includes('eighth_sphere') || url.includes('eighth-sphere') || t.includes('eighth') || t.includes('8th')) return 'eighth-sphere';
    if (id.includes('high_roller') || url.includes('high-roller') || t.includes('high roller')) return 'high-roller';
    if (id.includes('the_breach') || url.includes('the-breach') || t.includes('breach')) return 'the-breach';
    if (id.includes('babalon') || url.includes('babalon') || t.includes('babalon')) return 'babalon';
    if (id.includes('excavating') || url.includes('excavating') || t.includes('excavating')) return 'excavating';
    if (id.includes('wait_till') || url.includes('wait-till') || t.includes('wait till')) return 'wait-till-you-see-it';
    const clean = t.replace(/\.[a-z0-9]+$/i, '').trim();
    return clean.length >= 3 ? clean : null;
  }, [currentTrack, currentTrackTitle]);

  const counts = useMemo(() => {
    let currentTrackCount = 0;
    let excavating = 0, waitSee = 0, synchroVox = 0, radiator = 0, thelema = 0, eighthSphere = 0, highRoller = 0, theBreach = 0, babalon = 0, videos = 0, stills = 0, driveIn = 0;
    assets.forEach((a) => {
      const isVid = a.mediaType === 'video' || a.type === 'video' || a.url?.endsWith('.webm') || a.url?.endsWith('.mp4');
      const urlLower = (a.url || '').toLowerCase();
      const nameLower = (a.name || '').toLowerCase();

      if (currentKeyword && (urlLower.includes(currentKeyword) || nameLower.includes(currentKeyword))) {
        currentTrackCount++;
      } else if (a.songId && currentTrack?.id && a.songId === currentTrack.id) {
        currentTrackCount++;
      }

      if (urlLower.includes('excavating')) excavating++;
      if (urlLower.includes('wait-till-you-see-it')) waitSee++;
      if (urlLower.includes('radiator')) radiator++;
      if (urlLower.includes('thelema-mountain')) thelema++;
      if (urlLower.includes('eighth-sphere')) eighthSphere++;
      if (urlLower.includes('high-roller')) highRoller++;
      if (urlLower.includes('the-breach')) theBreach++;
      if (urlLower.includes('babalon')) babalon++;
      if (urlLower.includes('synchro-vox') || urlLower.includes('puppet') || nameLower.includes('mouth') || nameLower.includes('character_') || nameLower.includes('transform_')) synchroVox++;
      if (isVid) videos++; else stills++;
      if (urlLower.includes('iz-') || urlLower.includes('drive-in')) driveIn++;
    });
    return { all: assets.length, currentTrack: currentTrackCount, excavating, waitSee, synchroVox, radiator, thelema, eighthSphere, highRoller, theBreach, babalon, videos, stills, driveIn };
  }, [assets, currentKeyword, currentTrack]);

  // If active category has zero items or project was reset, automatically reset to 'ALL'
  useEffect(() => {
    if (activeCategory === 'ALL') return;
    if (allFolders.includes(activeCategory)) return;
    const catMap = {
      CURRENT_TRACK: counts.currentTrack,
      EXCAVATING: counts.excavating,
      WAIT_SEE: counts.waitSee,
      RADIATOR: counts.radiator,
      THELEMA: counts.thelema,
      EIGHTH_SPHERE: counts.eighthSphere,
      HIGH_ROLLER: counts.highRoller,
      THE_BREACH: counts.theBreach,
      BABALON: counts.babalon,
      SYNCHRO_VOX: counts.synchroVox,
      VIDEOS: counts.videos,
      STILLS: counts.stills,
      DRIVE_IN: counts.driveIn,
    };
    if (!catMap[activeCategory] || catMap[activeCategory] === 0) {
      setActiveCategory('ALL');
    }
  }, [counts, activeCategory, allFolders]);

  const filteredItems = useMemo(() => {
    return assets.map((a, origIndex) => ({ ...a, origIndex })).filter((asset) => {
      const isVid = asset.mediaType === 'video' || asset.type === 'video' || asset.url?.endsWith('.webm') || asset.url?.endsWith('.mp4');
      const urlLower = (asset.url || '').toLowerCase();
      const nameLower = (asset.name || '').toLowerCase();

      if (activeCategory === 'CURRENT_TRACK') {
        if (currentKeyword && (urlLower.includes(currentKeyword) || nameLower.includes(currentKeyword))) return true;
        if (asset.songId && currentTrack?.id && asset.songId === currentTrack.id) return true;
        return false;
      }

      if (allFolders.includes(activeCategory)) {
        return asset.folder === activeCategory;
      }

      if (activeCategory === 'SYNCHRO_VOX' && !urlLower.includes('synchro-vox') && !urlLower.includes('puppet') && !nameLower.includes('mouth') && !nameLower.includes('character_') && !nameLower.includes('transform_')) return false;
      if (activeCategory === 'EXCAVATING' && !urlLower.includes('excavating')) return false;
      if (activeCategory === 'WAIT_SEE' && !urlLower.includes('wait-till-you-see-it')) return false;
      if (activeCategory === 'RADIATOR' && !urlLower.includes('radiator')) return false;
      if (activeCategory === 'THELEMA' && !urlLower.includes('thelema-mountain')) return false;
      if (activeCategory === 'EIGHTH_SPHERE' && !urlLower.includes('eighth-sphere')) return false;
      if (activeCategory === 'HIGH_ROLLER' && !urlLower.includes('high-roller')) return false;
      if (activeCategory === 'THE_BREACH' && !urlLower.includes('the-breach')) return false;
      if (activeCategory === 'BABALON' && !urlLower.includes('babalon')) return false;
      if (activeCategory === 'VIDEOS' && !isVid) return false;
      if (activeCategory === 'STILLS' && isVid) return false;
      if (activeCategory === 'DRIVE_IN' && !urlLower.includes('iz-') && !urlLower.includes('drive-in')) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchName = nameLower.includes(q);
        const matchUrl = urlLower.includes(q);
        const matchFolder = (asset.folder || '').toLowerCase().includes(q);
        if (!matchName && !matchUrl && !matchFolder) return false;
      }
      return true;
    });
  }, [assets, activeCategory, searchQuery, currentKeyword, currentTrack, allFolders]);

  const selectedAsset = assets[selectedAssetIndex] || null;
  const selectedIsVideo = selectedAsset?.mediaType === 'video' || selectedAsset?.type === 'video' || selectedAsset?.url?.endsWith('.webm') || selectedAsset?.url?.endsWith('.mp4');

  // Preview cycle navigation (cycles backwards/forwards through media bin assets)
  const handlePrevAsset = useCallback(() => {
    if (assets.length === 0) return;
    onSelectAsset((selectedAssetIndex - 1 + assets.length) % assets.length);
  }, [assets.length, onSelectAsset, selectedAssetIndex]);

  const handleNextAsset = useCallback(() => {
    if (assets.length === 0) return;
    onSelectAsset((selectedAssetIndex + 1) % assets.length);
  }, [assets.length, onSelectAsset, selectedAssetIndex]);

  // Lightbox keyboard navigation (Escape = close, Left/Right = cycle)
  useEffect(() => {
    if (lightboxIndex == null) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setLightboxIndex(null);
      } else if (e.key === 'ArrowLeft') {
        setLightboxIndex((curr) => (curr > 0 ? curr - 1 : assets.length - 1));
      } else if (e.key === 'ArrowRight') {
        setLightboxIndex((curr) => (curr < assets.length - 1 ? curr + 1 : 0));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxIndex, assets.length]);

  // Toggle a puppet slot: clicking the same slot clears it; clicking a new one assigns it exclusively
  const handleSlotToggle = (slotKey, assetId) => {
    setPuppetSlots((prev) => ({
      ...prev,
      // If this asset is already in this slot, clear it; else assign (and remove from any other slot)
      ...Object.fromEntries(
        Object.keys(prev).map((k) => [
          k,
          k === slotKey
            ? (prev[k] === assetId ? null : assetId)   // toggle
            : prev[k] === assetId ? null : prev[k],     // evict from other slots
        ])
      ),
    }));
  };

  const handleFileUpload = (e) => {
    const files = Array.from(e.target.files);
    const targetFolder = allFolders.includes(activeCategory) ? activeCategory : null;
    const newAssets = files.map((file) => {
      const isVideo = file.type.startsWith('video/') || file.name.endsWith('.mp4') || file.name.endsWith('.webm') || file.name.endsWith('.mov');
      const url = URL.createObjectURL(file);
      const asset = {
        id: Math.random().toString(36).substring(2, 9),
        name: file.name,
        url,
        mediaType: isVideo ? 'video' : 'image',
        duration: isVideo ? 0 : 5,
        folder: targetFolder,
      };
      if (isVideo) {
        const v = document.createElement('video');
        v.preload = 'metadata';
        v.src = url;
        v.onloadedmetadata = () => {
          if (v.duration && !Number.isNaN(v.duration)) {
            asset.duration = v.duration;
          }
        };
      }
      return asset;
    });
    onAddAssets(newAssets);
    e.target.value = '';
  };

  const handleFolderUpload = (e) => {
    const files = Array.from(e.target.files);
    if (!files.length) return;
    const discovered = new Set();
    const newAssets = files.map((file) => {
      const relPath = file.webkitRelativePath || '';
      const parts = relPath.split('/');
      let folder = parts.length > 1 ? parts[0] : (allFolders.includes(activeCategory) ? activeCategory : null);
      if (folder) discovered.add(folder);
      const isVideo = file.type.startsWith('video/') || file.name.endsWith('.mp4') || file.name.endsWith('.webm') || file.name.endsWith('.mov');
      const url = URL.createObjectURL(file);
      const asset = {
        id: Math.random().toString(36).substring(2, 9),
        name: file.name,
        url,
        mediaType: isVideo ? 'video' : 'image',
        duration: isVideo ? 0 : 5,
        folder: folder || null,
      };
      if (isVideo) {
        const v = document.createElement('video');
        v.preload = 'metadata';
        v.src = url;
        v.onloadedmetadata = () => {
          if (v.duration && !Number.isNaN(v.duration)) {
            asset.duration = v.duration;
          }
        };
      }
      return asset;
    });
    if (discovered.size > 0) {
      setUserFolders((prev) => Array.from(new Set([...prev, ...discovered])));
      const firstDiscovered = Array.from(discovered)[0];
      if (firstDiscovered) setActiveCategory(firstDiscovered);
    }
    onAddAssets(newAssets);
    e.target.value = '';
  };

  const handleClearAll = () => {
    if (window.confirm('Clear all media assets and custom folders for a clean slate?')) {
      setUserFolders([]);
      setActiveCategory('ALL');
      try {
        localStorage.removeItem('kineticut_user_folders');
        localStorage.setItem('kineticut_blank_slate', 'true');
      } catch (_) {}
      onClearAll();
    }
  };

  // Auto-assign phoneme slots from Synchro-Vox faces folder
  const handleAutoAssignVisemes = useCallback(() => {
    const synchroAssets = assets.filter((a) =>
      a.url?.includes('synchro-vox') ||
      a.url?.includes('puppet') ||
      a.name?.toLowerCase().includes('mouth') ||
      a.name?.toLowerCase().includes('speaking') ||
      a.name?.toLowerCase().includes('talking') ||
      a.name?.toLowerCase().includes('character_')
    );
    if (!synchroAssets.length) return;

    const findMatch = (terms) => {
      for (const t of terms) {
        const found = synchroAssets.find((a) => (a.name || a.url || '').toLowerCase().includes(t.toLowerCase()));
        if (found) return found.id;
      }
      return null;
    };

    const restId    = findMatch(['speaking_in_1960s', 'speaking_in_las', 'talking_in_las', 'speaking_with_las', 'rest', 'speaking']) || synchroAssets[0]?.id;
    const openId    = findMatch(['mouth_open_talking', 'opening_mouth_wide_20261009000343.jpg', 'open_mouth_pose', 'open']) || synchroAssets[1]?.id;
    const narrowId  = findMatch(['intense_mou', 'talking_pose_with_open', 'narrow']) || synchroAssets[2]?.id;
    const wideId    = findMatch(['mouth_wide_open', 'screaming', 'wide']) || synchroAssets[3]?.id;
    const teethId   = findMatch(['intense_vocaliz', 'teeth', 'posing_with_open']) || synchroAssets[4]?.id;
    const puckerId  = findMatch(['mouth_pose', 'to_speak', 'pucker']) || synchroAssets[5]?.id;
    const midOpenId = findMatch(['open_mouth_pose_2', 'opening_mouth_widely', 'mid']) || synchroAssets[6]?.id;
    const snapId    = findMatch(['talking_pose_mouth_open', 'speaking_with_mouth', 'snap']) || synchroAssets[7]?.id;

    setPuppetSlots({
      rest: restId,
      open: openId,
      narrow: narrowId,
      wide: wideId,
      teeth: teethId,
      pucker: puckerId,
      midOpen: midOpenId,
      snap: snapId,
    });
    setPuppetEnabled?.(true);
  }, [assets, setPuppetSlots, setPuppetEnabled]);

  const visibleSlots = getSlotsForMode(puppetMode);

  return (
    <div style={{
      width: 310,
      backgroundColor: 'var(--bg-panel)',
      borderRight: '1px solid var(--border-dim)',
      padding: 14,
      display: 'flex',
      flexDirection: 'column',
      gap: 10,
      fontSize: 11,
      color: 'var(--text-primary)',
      fontFamily: 'var(--font-label)',
      position: 'relative',
      zIndex: 2,
      overflowY: 'auto',
      overscrollBehavior: 'contain',
    }}>

      {/* ── HEADER ── */}
      <h3 style={{
        margin: 0,
        color: 'var(--accent-orange)',
        fontSize: 16,
        letterSpacing: '3px',
        fontFamily: "'Bebas Neue', var(--font-mono)",
        borderBottom: '1px solid var(--border-dim)',
        paddingBottom: 8,
        textShadow: '0 0 10px var(--accent-orange-glow)',
      }}>
        📁 MEDIA BIN
      </h3>

      {/* ── FILE & FOLDER DROP ZONE ── */}
      <div style={{ display: 'flex', gap: 4 }}>
        <label
          style={{
            flex: 1,
            backgroundColor: 'var(--bg-panel-alt)',
            border: '1px dashed var(--border-mid)',
            padding: '8px 4px',
            borderRadius: 5,
            textAlign: 'center',
            cursor: 'pointer',
            color: 'var(--accent-blue)',
            fontWeight: 700,
            fontSize: 9,
            letterSpacing: 0.5,
            transition: 'border-color 0.15s, background-color 0.15s',
            lineHeight: 1.4,
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.borderColor = 'var(--accent-orange)';
            e.currentTarget.style.backgroundColor = 'var(--accent-orange-dim)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.borderColor = 'var(--border-mid)';
            e.currentTarget.style.backgroundColor = 'var(--bg-panel-alt)';
          }}
        >
          + UPLOAD FILES
          <span style={{ display: 'block', fontSize: 7, color: 'var(--text-dim)', fontWeight: 400, marginTop: 2 }}>
            images · video · gif
          </span>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={MEDIA_ACCEPT}
            onChange={handleFileUpload}
            style={{ display: 'none' }}
          />
        </label>

        <label
          style={{
            flex: 1,
            backgroundColor: 'var(--bg-panel-alt)',
            border: '1px dashed var(--border-mid)',
            padding: '8px 4px',
            borderRadius: 5,
            textAlign: 'center',
            cursor: 'pointer',
            color: '#38bdf8',
            fontWeight: 700,
            fontSize: 9,
            letterSpacing: 0.5,
            transition: 'border-color 0.15s, background-color 0.15s',
            lineHeight: 1.4,
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.borderColor = '#38bdf8';
            e.currentTarget.style.backgroundColor = 'rgba(56, 189, 248, 0.12)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.borderColor = 'var(--border-mid)';
            e.currentTarget.style.backgroundColor = 'var(--bg-panel-alt)';
          }}
        >
          📁 UPLOAD FOLDER
          <span style={{ display: 'block', fontSize: 7, color: 'var(--text-dim)', fontWeight: 400, marginTop: 2 }}>
            keeps folder name
          </span>
          <input
            ref={folderInputRef}
            type="file"
            webkitdirectory=""
            directory=""
            multiple
            onChange={handleFolderUpload}
            style={{ display: 'none' }}
          />
        </label>
      </div>

      {/* ── AI FLIPBOOK STUDIO BUTTON ── */}
      {onOpenStudio && (
        <button
          type="button"
          onClick={onOpenStudio}
          style={{
            backgroundColor: 'rgba(0, 229, 255, 0.08)',
            border: '1px solid rgba(0, 229, 255, 0.45)',
            color: '#00e5ff',
            padding: '5px 8px',
            borderRadius: 4,
            fontWeight: 700,
            fontSize: 8.5,
            letterSpacing: 0.5,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 5,
            fontFamily: "'Syncopate', sans-serif",
            transition: 'all 0.15s',
            boxShadow: '0 0 8px rgba(0, 229, 255, 0.15)',
          }}
          title="Open AI Choreography & Flipbook Studio to generate new living reels, flipbooks, and prompts"
        >
          🎞️ FLIPBOOK STUDIO →
        </button>
      )}

      {/* ── CLEAR ALL & RESTORE DEMOS ROW ── */}
      <div style={{ display: 'flex', gap: 4 }}>
        <button
          type="button"
          onClick={handleClearAll}
          disabled={assets.length === 0}
          style={{
            flex: 1,
            backgroundColor: assets.length === 0 ? 'var(--bg-panel-alt)' : 'rgba(127,29,29,0.6)',
            color: assets.length === 0 ? 'var(--text-dim)' : '#fecaca',
            border: `1px solid ${assets.length === 0 ? 'var(--border-dim)' : '#991b1b'}`,
            padding: '6px 8px',
            borderRadius: 4,
            fontWeight: 700,
            cursor: assets.length === 0 ? 'not-allowed' : 'pointer',
            fontSize: 9.5,
            fontFamily: 'var(--font-label)',
            transition: 'all 0.15s',
          }}
        >
          🗑 CLEAR ALL / RESET
        </button>
        {assets.length === 0 && onRestoreDemos && (
          <button
            type="button"
            onClick={onRestoreDemos}
            style={{
              flex: 1,
              backgroundColor: 'rgba(16, 185, 129, 0.15)',
              border: '1px solid rgba(16, 185, 129, 0.5)',
              color: '#6ee7b7',
              padding: '6px 8px',
              borderRadius: 4,
              fontWeight: 700,
              cursor: 'pointer',
              fontSize: 9,
              fontFamily: 'var(--font-mono)',
              transition: 'all 0.15s',
            }}
            title="Load demo assets showcase (400+ files)"
          >
            📥 RESTORE DEMOS
          </button>
        )}
      </div>

      {/* ── SELECTED ASSET PREVIEW PANEL ── */}
      {selectedAsset && (
        <div style={{
          backgroundColor: 'var(--bg-secondary)',
          border: '1px solid var(--border-bright)',
          borderRadius: 6,
          padding: 8,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}>
          {/* Header row: Index counter & Name / Inline rename */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              <button
                type="button"
                onClick={handlePrevAsset}
                style={{
                  background: 'var(--bg-panel-alt)',
                  border: '1px solid var(--border-mid)',
                  color: 'var(--text-primary)',
                  borderRadius: 3,
                  padding: '1px 5px',
                  fontSize: 10,
                  cursor: 'pointer',
                  fontWeight: 800,
                  lineHeight: 1.2,
                }}
                title="Preview previous media asset (‹)"
              >
                ‹
              </button>
              <span style={{
                fontSize: 8,
                color: 'var(--accent-orange)',
                fontFamily: 'var(--font-mono, monospace)',
                fontWeight: 800,
                padding: '0 2px',
              }}>
                #{selectedAssetIndex + 1}/{assets.length}
              </span>
              <button
                type="button"
                onClick={handleNextAsset}
                style={{
                  background: 'var(--bg-panel-alt)',
                  border: '1px solid var(--border-mid)',
                  color: 'var(--text-primary)',
                  borderRadius: 3,
                  padding: '1px 5px',
                  fontSize: 10,
                  cursor: 'pointer',
                  fontWeight: 800,
                  lineHeight: 1.2,
                }}
                title="Preview next media asset (›)"
              >
                ›
              </button>
            </div>

            {isRenaming ? (
              <input
                autoFocus
                type="text"
                value={renameText}
                onChange={(e) => setRenameText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    onRenameAsset(selectedAsset.id, renameText);
                    setIsRenaming(false);
                  } else if (e.key === 'Escape') {
                    setIsRenaming(false);
                  }
                }}
                onBlur={() => {
                  onRenameAsset(selectedAsset.id, renameText);
                  setIsRenaming(false);
                }}
                style={{
                  flex: 1,
                  background: 'var(--bg-panel)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--accent-orange)',
                  borderRadius: 3,
                  fontSize: 9,
                  padding: '1px 4px',
                }}
              />
            ) : (
              <span
                onDoubleClick={() => {
                  setRenameText(selectedAsset.name || '');
                  setIsRenaming(true);
                }}
                title="Double-click to rename"
                style={{
                  flex: 1,
                  fontSize: 9,
                  fontWeight: 700,
                  color: 'var(--text-primary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  cursor: 'text',
                }}
              >
                {selectedAsset.name || 'Untitled Asset'}
              </span>
            )}

            <button
              type="button"
              onClick={() => {
                if (isRenaming) {
                  onRenameAsset(selectedAsset.id, renameText);
                  setIsRenaming(false);
                } else {
                  setRenameText(selectedAsset.name || '');
                  setIsRenaming(true);
                }
              }}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text-dim)',
                cursor: 'pointer',
                fontSize: 9,
                padding: '0 2px',
              }}
              title="Rename asset"
            >
              ✎
            </button>
          </div>

          {/* Large media display with quick-cycle overlay arrows */}
          <div
            style={{
              position: 'relative',
              width: '100%',
              height: 125,
              backgroundColor: '#000',
              borderRadius: 4,
              overflow: 'hidden',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: '1px solid var(--border-dim)',
            }}
          >
            {/* Clickable media to open lightbox */}
            <div
              onClick={() => setLightboxIndex(selectedAssetIndex)}
              style={{
                width: '100%',
                height: '100%',
                cursor: 'zoom-in',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
              title="Click to view full lightbox"
            >
              {selectedAsset?.url ? (
                selectedIsVideo ? (
                  <video
                    key={selectedAsset.id || selectedAsset.url}
                    src={selectedAsset.url}
                    controls
                    autoPlay
                    loop
                    muted
                    playsInline
                    style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                  />
                ) : (
                  <img
                    key={selectedAsset.id || selectedAsset.url}
                    src={selectedAsset.url}
                    alt={selectedAsset.name}
                    style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                  />
                )
              ) : (
                <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>No Media Selected</span>
              )}
            </div>

            {/* Overlay arrow: Previous */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handlePrevAsset();
              }}
              style={{
                position: 'absolute',
                left: 4,
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'rgba(0,0,0,0.65)',
                border: '1px solid rgba(255,255,255,0.25)',
                color: '#fff',
                fontSize: 14,
                padding: '4px 6px',
                borderRadius: 3,
                cursor: 'pointer',
                zIndex: 5,
                lineHeight: 1,
              }}
              title="Previous file in media list (‹)"
            >
              ‹
            </button>

            {/* Overlay arrow: Next */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleNextAsset();
              }}
              style={{
                position: 'absolute',
                right: 4,
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'rgba(0,0,0,0.65)',
                border: '1px solid rgba(255,255,255,0.25)',
                color: '#fff',
                fontSize: 14,
                padding: '4px 6px',
                borderRadius: 3,
                cursor: 'pointer',
                zIndex: 5,
                lineHeight: 1,
              }}
              title="Next file in media list (›)"
            >
              ›
            </button>

            <span
              onClick={() => setLightboxIndex(selectedAssetIndex)}
              style={{
                position: 'absolute',
                top: 4,
                right: 4,
                background: 'rgba(0,0,0,0.7)',
                color: '#fff',
                fontSize: 8,
                padding: '2px 4px',
                borderRadius: 2,
                cursor: 'zoom-in',
                zIndex: 4,
              }}
            >
              🔍 ENLARGE
            </span>
          </div>

          {/* Action buttons: Prev / Next preview, Reorder ⇦ ⇨, Dupe, + Timeline, Delete */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            <button
              type="button"
              onClick={handlePrevAsset}
              style={{
                flex: 1,
                background: 'var(--bg-panel-alt)',
                border: '1px solid var(--border-mid)',
                color: 'var(--text-primary)',
                borderRadius: 3,
                padding: '4px 0',
                fontSize: 9,
                fontWeight: 700,
                cursor: 'pointer',
              }}
              title="Preview previous file in Media Bin"
            >
              ◀ PREV
            </button>
            <button
              type="button"
              onClick={handleNextAsset}
              style={{
                flex: 1,
                background: 'var(--bg-panel-alt)',
                border: '1px solid var(--border-mid)',
                color: 'var(--text-primary)',
                borderRadius: 3,
                padding: '4px 0',
                fontSize: 9,
                fontWeight: 700,
                cursor: 'pointer',
              }}
              title="Preview next file in Media Bin"
            >
              NEXT ▶
            </button>
            <button
              type="button"
              disabled={selectedAssetIndex <= 0}
              onClick={() => onReorderAssets(selectedAssetIndex, selectedAssetIndex - 1)}
              style={{
                background: 'var(--bg-panel-alt)',
                border: '1px solid var(--border-mid)',
                color: selectedAssetIndex <= 0 ? 'var(--text-dim)' : 'var(--text-primary)',
                borderRadius: 3,
                padding: '4px 4px',
                fontSize: 8,
                fontWeight: 700,
                cursor: selectedAssetIndex <= 0 ? 'not-allowed' : 'pointer',
              }}
              title="Shift this item earlier in Media Bin & timeline sequence"
            >
              ⇦ ORDER
            </button>
            <button
              type="button"
              disabled={selectedAssetIndex >= assets.length - 1}
              onClick={() => onReorderAssets(selectedAssetIndex, selectedAssetIndex + 1)}
              style={{
                background: 'var(--bg-panel-alt)',
                border: '1px solid var(--border-mid)',
                color: selectedAssetIndex >= assets.length - 1 ? 'var(--text-dim)' : 'var(--text-primary)',
                borderRadius: 3,
                padding: '4px 4px',
                fontSize: 8,
                fontWeight: 700,
                cursor: selectedAssetIndex >= assets.length - 1 ? 'not-allowed' : 'pointer',
              }}
              title="Shift this item later in Media Bin & timeline sequence"
            >
              ORDER ⇨
            </button>
            <button
              type="button"
              onClick={() => onDuplicateAsset(selectedAsset.id)}
              style={{
                background: 'var(--bg-panel-alt)',
                border: '1px solid var(--border-mid)',
                color: 'var(--text-primary)',
                borderRadius: 3,
                padding: '4px 5px',
                fontSize: 8,
                fontWeight: 700,
                cursor: 'pointer',
              }}
              title="Duplicate this asset in the bin (so you can assign it to multiple Synchro-Vox phoneme slots)"
            >
              ⧉ DUPE
            </button>
            <button
              type="button"
              onClick={() => onAddToTimeline(selectedAsset.id)}
              style={{
                background: 'var(--accent-orange-dim)',
                border: '1px solid var(--accent-orange)',
                color: 'var(--accent-orange)',
                borderRadius: 3,
                padding: '4px 5px',
                fontSize: 8,
                fontWeight: 800,
                cursor: 'pointer',
              }}
              title="Drop this item onto the timeline at current playhead"
            >
              + TL
            </button>
            <button
              type="button"
              onClick={() => onRemoveAsset(selectedAsset.id)}
              style={{
                background: 'rgba(239, 68, 68, 0.2)',
                border: '1px solid #ef4444',
                color: '#fca5a5',
                borderRadius: 3,
                padding: '4px 5px',
                fontSize: 9,
                cursor: 'pointer',
              }}
              title="Delete asset from bin"
            >
              🗑
            </button>
          </div>

          {/* Quick Folder Assigner */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
            <span style={{ fontSize: 7, color: 'var(--text-dim)', letterSpacing: 0.5, fontWeight: 700 }}>
              FOLDER:
            </span>
            <select
              value={selectedAsset.folder || ''}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '__NEW__') {
                  const name = window.prompt('Enter new folder name:');
                  if (name?.trim()) {
                    const clean = name.trim();
                    if (!userFolders.includes(clean)) {
                      setUserFolders((prev) => [...prev, clean]);
                    }
                    onSetAssetFolder(selectedAsset.id, clean);
                  }
                } else {
                  onSetAssetFolder(selectedAsset.id, val || null);
                }
              }}
              style={{
                flex: 1,
                background: 'var(--bg-panel-alt)',
                border: '1px solid var(--border-mid)',
                color: selectedAsset.folder ? 'var(--accent-orange)' : 'var(--text-dim)',
                borderRadius: 2,
                padding: '2px 4px',
                fontSize: 8,
                fontFamily: 'var(--font-mono)',
                outline: 'none',
              }}
            >
              <option value="">(No Folder / Root)</option>
              {allFolders.map((f) => (
                <option key={f} value={f}>📁 {f}</option>
              ))}
              <option value="__NEW__">+ New Folder...</option>
            </select>
            {selectedAsset.folder && (
              <button
                type="button"
                onClick={() => onSetAssetFolder(selectedAsset.id, null)}
                title="Remove asset from folder"
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-dim)',
                  fontSize: 8,
                  cursor: 'pointer',
                  padding: '0 2px',
                }}
              >
                ✕
              </button>
            )}
          </div>

          {/* Quick Synchro-Vox Mouth Shape Assigner */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 2 }}>
            <span style={{ fontSize: 7, color: 'var(--text-dim)', letterSpacing: 0.5, fontWeight: 700 }}>
              ASSIGN MOUTH SHAPE:
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
              {visibleSlots.map(({ key, label, color }) => {
                const isTagged = puppetSlots?.[key] === selectedAsset.id;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleSlotToggle(key, selectedAsset.id)}
                    style={{
                      background: isTagged ? color : 'rgba(0,0,0,0.5)',
                      color: isTagged ? '#fff' : 'var(--text-dim)',
                      border: isTagged ? `1px solid ${color}` : '1px solid var(--border-mid)',
                      borderRadius: 3,
                      padding: '2px 5px',
                      fontSize: 8,
                      fontWeight: 800,
                      cursor: 'pointer',
                      boxShadow: isTagged ? `0 0 6px ${color}` : 'none',
                      transition: 'all 0.1s',
                    }}
                    title={`Assign this asset as mouth shape: ${label}`}
                  >
                    {isTagged ? `✓ ${label}` : label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ── FILTER TABS & SEARCH BAR ── */}
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
        paddingBottom: 4,
        borderBottom: '1px solid var(--border-dim)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="text"
            placeholder="🔍 Search bin assets..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{
              flex: 1,
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border-mid)',
              color: 'var(--text-bright)',
              borderRadius: 3,
              padding: '3px 6px',
              fontSize: 9,
              fontFamily: 'var(--font-mono, monospace)',
              outline: 'none',
            }}
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-dim)',
                fontSize: 10,
                cursor: 'pointer',
                padding: '0 4px',
              }}
              title="Clear search"
            >
              ✕
            </button>
          )}
        </div>

        {/* Filter Pills */}
        <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', alignItems: 'center' }}>
          {/* ALL items */}
          <button
            type="button"
            onClick={() => setActiveCategory('ALL')}
            style={{
              background: activeCategory === 'ALL' ? 'var(--accent-orange)' : 'var(--bg-secondary)',
              color: activeCategory === 'ALL' ? '#000' : 'var(--text-dim)',
              border: `1px solid ${activeCategory === 'ALL' ? 'var(--accent-orange)' : 'var(--border-dim)'}`,
              borderRadius: 2,
              padding: '2px 5px',
              fontSize: 8,
              fontWeight: activeCategory === 'ALL' ? 800 : 600,
              cursor: 'pointer',
              fontFamily: 'var(--font-mono, monospace)',
              letterSpacing: 0.2,
              whiteSpace: 'nowrap',
            }}
          >
            ALL ({counts.all})
          </button>

          {/* CURRENT TRACK (if available and matching items) */}
          {counts.currentTrack > 0 && (currentTrack || currentTrackTitle) && (
            <button
              type="button"
              onClick={() => setActiveCategory('CURRENT_TRACK')}
              style={{
                background: activeCategory === 'CURRENT_TRACK' ? '#06b6d4' : 'rgba(6, 182, 212, 0.12)',
                color: activeCategory === 'CURRENT_TRACK' ? '#000' : '#22d3ee',
                border: `1px solid ${activeCategory === 'CURRENT_TRACK' ? '#22d3ee' : 'rgba(34, 211, 238, 0.45)'}`,
                borderRadius: 2,
                padding: '2px 5px',
                fontSize: 8,
                fontWeight: activeCategory === 'CURRENT_TRACK' ? 800 : 700,
                cursor: 'pointer',
                fontFamily: 'var(--font-mono, monospace)',
                letterSpacing: 0.2,
                whiteSpace: 'nowrap',
                boxShadow: '0 0 4px rgba(6, 182, 212, 0.2)',
              }}
            >
              🎵 CURRENT TRACK ({counts.currentTrack})
            </button>
          )}

          {/* User Custom Folders */}
          {allFolders.map((folder) => {
            const active = activeCategory === folder;
            const cnt = folderCounts[folder] || 0;
            return (
              <div
                key={`user_f_${folder}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'copy';
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const assetId = e.dataTransfer.getData('application/x-kinet-asset');
                  if (assetId) {
                    onSetAssetFolder?.(assetId, folder);
                  }
                }}
                onClick={() => setActiveCategory(folder)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  background: active ? 'var(--accent-orange)' : 'rgba(255, 107, 0, 0.08)',
                  color: active ? '#000' : 'var(--text-bright)',
                  border: `1px solid ${active ? 'var(--accent-orange)' : 'rgba(255, 107, 0, 0.35)'}`,
                  borderRadius: 2,
                  padding: '2px 5px',
                  fontSize: 8,
                  fontWeight: active ? 800 : 700,
                  cursor: 'pointer',
                  fontFamily: 'var(--font-mono, monospace)',
                  letterSpacing: 0.2,
                  whiteSpace: 'nowrap',
                }}
                title={`Folder "${folder}" — Click to filter, or drag an asset here to assign`}
              >
                <span>📁 {folder.toUpperCase()} ({cnt})</span>
                <span
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeleteFolder(folder);
                  }}
                  title={`Delete folder "${folder}"`}
                  style={{
                    marginLeft: 2,
                    opacity: 0.7,
                    fontSize: 8,
                    lineHeight: 1,
                    cursor: 'pointer',
                    padding: '0 2px',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.opacity = '1')}
                  onMouseLeave={(e) => (e.currentTarget.style.opacity = '0.7')}
                >
                  ✕
                </span>
              </div>
            );
          })}

          {/* ➕ FOLDER BUTTON / INLINE FORM */}
          {isCreatingFolder ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleCreateFolder();
              }}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}
            >
              <input
                autoFocus
                type="text"
                placeholder="Folder..."
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setIsCreatingFolder(false);
                    setNewFolderName('');
                  }
                }}
                style={{
                  background: 'var(--bg-panel-alt)',
                  border: '1px solid var(--accent-orange)',
                  color: 'var(--text-bright)',
                  fontSize: 8,
                  padding: '2px 4px',
                  borderRadius: 2,
                  fontFamily: 'var(--font-mono)',
                  width: 70,
                  outline: 'none',
                }}
              />
              <button
                type="submit"
                style={{
                  background: 'var(--accent-orange)',
                  color: '#000',
                  border: 'none',
                  borderRadius: 2,
                  padding: '2px 4px',
                  fontSize: 8,
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                ✓
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsCreatingFolder(false);
                  setNewFolderName('');
                }}
                style={{
                  background: 'transparent',
                  color: 'var(--text-dim)',
                  border: 'none',
                  fontSize: 8,
                  cursor: 'pointer',
                  padding: '0 2px',
                }}
              >
                ✕
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setIsCreatingFolder(true)}
              style={{
                background: 'rgba(255, 107, 0, 0.1)',
                border: '1px dashed var(--accent-orange)',
                color: 'var(--accent-orange)',
                borderRadius: 2,
                padding: '2px 5px',
                fontSize: 8,
                fontWeight: 700,
                cursor: 'pointer',
                fontFamily: 'var(--font-mono, monospace)',
                whiteSpace: 'nowrap',
              }}
              title="Create a new custom folder for your assets"
            >
              ➕ FOLDER
            </button>
          )}

          {/* Demo Song Folder Pills — ONLY rendered when demo assets exist! */}
          {[
            ...(counts.radiator > 0 ? [{ id: 'RADIATOR', label: `🔥 RADIATOR (${counts.radiator})` }] : []),
            ...(counts.thelema > 0 ? [{ id: 'THELEMA', label: `🏔 THELEMA (${counts.thelema})` }] : []),
            ...(counts.eighthSphere > 0 ? [{ id: 'EIGHTH_SPHERE', label: `🌑 8TH SPHERE (${counts.eighthSphere})` }] : []),
            ...(counts.highRoller > 0 ? [{ id: 'HIGH_ROLLER', label: `🎲 HIGH ROLLER (${counts.highRoller})` }] : []),
            ...(counts.theBreach > 0 ? [{ id: 'THE_BREACH', label: `⚡ THE BREACH (${counts.theBreach})` }] : []),
            ...(counts.babalon > 0 ? [{ id: 'BABALON', label: `🏛 BABALON (${counts.babalon})` }] : []),
            ...(counts.excavating > 0 ? [{ id: 'EXCAVATING', label: `🛸 EXCAVATING (${counts.excavating})` }] : []),
            ...(counts.waitSee > 0 ? [{ id: 'WAIT_SEE', label: `👁 WAIT SEE (${counts.waitSee})` }] : []),
            ...(counts.synchroVox > 0 ? [{ id: 'SYNCHRO_VOX', label: `👄 SYNCHRO-VOX (${counts.synchroVox})` }] : []),
            ...(counts.videos > 0 ? [{ id: 'VIDEOS', label: `🎬 VID (${counts.videos})` }] : []),
            ...(counts.stills > 0 ? [{ id: 'STILLS', label: `🖼 STILLS (${counts.stills})` }] : []),
            ...(counts.driveIn > 0 ? [{ id: 'DRIVE_IN', label: `📼 DRIVE-IN (${counts.driveIn})` }] : []),
          ].map(({ id, label }) => {
            const active = activeCategory === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveCategory(id)}
                style={{
                  background: active ? 'var(--accent-orange)' : 'var(--bg-secondary)',
                  color: active ? '#000' : 'var(--text-dim)',
                  border: `1px solid ${active ? 'var(--accent-orange)' : 'var(--border-dim)'}`,
                  borderRadius: 2,
                  padding: '2px 5px',
                  fontSize: 8,
                  fontWeight: active ? 800 : 600,
                  cursor: 'pointer',
                  fontFamily: 'var(--font-mono, monospace)',
                  letterSpacing: 0.2,
                  whiteSpace: 'nowrap',
                }}
              >
                {label}
              </button>
            );
          })}
        </div>

        {activeCategory === 'SYNCHRO_VOX' && (
          <div style={{
            fontSize: 8,
            color: '#00e5ff',
            backgroundColor: 'rgba(0, 229, 255, 0.08)',
            border: '1px solid rgba(0, 229, 255, 0.3)',
            padding: '5px 7px',
            borderRadius: 3,
            lineHeight: 1.35,
          }}>
            👄 <strong>8 Curated Visemes for Video</strong>: REST, OPEN, NARROW, WIDE, TEETH, PUCKER, MID, SNAP.
            <div style={{ color: 'var(--text-dim)', fontSize: 7, marginTop: 2 }}>
              141 extra faces safely vaulted in <code>assets-vault/faces-yo/</code> for upcoming video projects.
            </div>
          </div>
        )}
      </div>

      {/* ── ASSET GRID (Drag & drop reorder + quick shift buttons) ── */}
      <div style={{
        flexGrow: 1,
        minHeight: 180,
        maxHeight: 380,
        overflowY: 'auto',
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gap: 7,
        alignContent: 'start',
      }}>
        {assets.length === 0 ? (
          <div style={{
            gridColumn: '1 / -1',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px 12px',
            background: 'rgba(0,0,0,0.35)',
            borderRadius: 6,
            border: '1px dashed var(--border-mid)',
            textAlign: 'center',
            gap: 7,
          }}>
            <div style={{ fontSize: 24 }}>📁</div>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-bright)' }}>
              Asset Bin Ready For Your Media
            </div>
            <div style={{ fontSize: 8.5, color: 'var(--text-dim)', maxWidth: 220, lineHeight: 1.4 }}>
              Create your own custom folders, upload files or drag an entire folder of photos & videos.
            </div>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 }}>
              <button
                type="button"
                onClick={() => setIsCreatingFolder(true)}
                style={{
                  background: 'var(--accent-orange-dim)',
                  border: '1px solid var(--accent-orange)',
                  color: 'var(--accent-orange)',
                  padding: '4px 8px',
                  borderRadius: 3,
                  fontSize: 8.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                ➕ NEW FOLDER
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                style={{
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border-bright)',
                  color: 'var(--text-primary)',
                  padding: '4px 8px',
                  borderRadius: 3,
                  fontSize: 8.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                📤 UPLOAD FILES
              </button>
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                style={{
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border-bright)',
                  color: '#38bdf8',
                  padding: '4px 8px',
                  borderRadius: 3,
                  fontSize: 8.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                📂 UPLOAD FOLDER
              </button>
              {onRestoreDemos && (
                <button
                  type="button"
                  onClick={onRestoreDemos}
                  style={{
                    background: 'rgba(16, 185, 129, 0.15)',
                    border: '1px solid rgba(16, 185, 129, 0.55)',
                    color: '#6ee7b7',
                    padding: '4px 8px',
                    borderRadius: 3,
                    fontSize: 8.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    marginTop: 4,
                  }}
                >
                  📥 RESTORE DEMO SHOWCASE
                </button>
              )}
            </div>
          </div>
        ) : filteredItems.length === 0 ? (
          <div style={{
            gridColumn: '1 / -1',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px 10px',
            background: 'rgba(0,0,0,0.2)',
            borderRadius: 6,
            border: '1px dashed var(--border-dim)',
            textAlign: 'center',
            gap: 6,
          }}>
            <div style={{ fontSize: 9.5, color: 'var(--text-dim)' }}>
              No items in folder <strong style={{ color: 'var(--accent-orange)' }}>{activeCategory}</strong>
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                style={{
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border-mid)',
                  color: 'var(--accent-orange)',
                  padding: '3px 7px',
                  borderRadius: 3,
                  fontSize: 8,
                  cursor: 'pointer',
                }}
              >
                + Upload into this folder
              </button>
              <button
                type="button"
                onClick={() => setActiveCategory('ALL')}
                style={{
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border-mid)',
                  color: 'var(--text-dim)',
                  padding: '3px 7px',
                  borderRadius: 3,
                  fontSize: 8,
                  cursor: 'pointer',
                }}
              >
                View ALL
              </button>
            </div>
          </div>
        ) : (
          filteredItems.map((asset) => {
          const index      = asset.origIndex;
          const isSelected = selectedAssetIndex === index;
          const isVideo    = asset.mediaType === 'video' || asset.type === 'video' || asset.url?.endsWith('.webm') || asset.url?.endsWith('.mp4');
          const isDropTarget = dragOverIndex === index;

          return (
            <div
              key={asset.id}
              draggable={true}
              onDragStart={(e) => {
                e.dataTransfer.setData('application/x-kinet-asset-index', String(index));
                e.dataTransfer.setData('application/x-kinet-asset', asset.id);
                e.dataTransfer.effectAllowed = 'copyMove';
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragOverIndex !== index) setDragOverIndex(index);
              }}
              onDragLeave={() => {
                if (dragOverIndex === index) setDragOverIndex(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverIndex(null);
                const rawIdx = e.dataTransfer.getData('application/x-kinet-asset-index');
                const fromIdx = parseInt(rawIdx, 10);
                if (!Number.isNaN(fromIdx) && fromIdx !== index) {
                  onReorderAssets?.(fromIdx, index);
                }
              }}
              onClick={() => onSelectAsset(index)}
              onDoubleClick={() => setLightboxIndex(index)}
              style={{
                position: 'relative',
                aspectRatio: '1',
                borderRadius: 4,
                overflow: 'hidden',
                border: isSelected
                  ? '2px solid var(--clip-selected-border)'
                  : isDropTarget
                    ? '2px dashed var(--accent-orange)'
                    : '1px solid var(--border-dim)',
                cursor: 'grab',
                backgroundColor: 'var(--bg-secondary)',
                boxShadow: isSelected
                  ? '0 0 8px var(--accent-orange-glow)'
                  : isDropTarget
                    ? '0 0 10px var(--accent-orange)'
                    : 'none',
                transform: isDropTarget ? 'scale(1.04)' : 'none',
                transition: 'box-shadow 0.12s, border-color 0.12s, transform 0.12s',
              }}
              title={`${asset.name} (Drag to reorder or drop on timeline · Double-click to enlarge)`}
            >
              {/* Thumbnail — lazy loaded image or video poster */}
              <LazyAssetThumbnail asset={asset} isVideo={isVideo} />

              {/* Order index badge */}
              <span style={{
                position: 'absolute',
                top: 2,
                left: 2,
                background: 'rgba(0,0,0,0.75)',
                color: isSelected ? 'var(--accent-orange)' : 'var(--text-dim)',
                fontSize: 7,
                padding: '1px 3px',
                borderRadius: 2,
                pointerEvents: 'none',
                fontFamily: 'var(--font-mono, monospace)',
                fontWeight: 700,
              }}>
                {index + 1}
              </span>

              {/* Video badge */}
              {isVideo && (
                <span style={{
                  position: 'absolute',
                  top: 2,
                  left: 18,
                  background: 'rgba(0,0,0,0.75)',
                  color: 'var(--accent-blue)',
                  fontSize: 7,
                  padding: '1px 3px',
                  borderRadius: 2,
                  pointerEvents: 'none',
                  fontWeight: 700,
                }}>
                  VID
                </span>
              )}

              {/* Folder badge */}
              {asset.folder && (
                <span style={{
                  position: 'absolute',
                  top: 2,
                  left: isVideo ? 36 : 18,
                  background: 'rgba(0,0,0,0.85)',
                  color: '#fbbf24',
                  fontSize: 6.5,
                  padding: '1px 3px',
                  borderRadius: 2,
                  pointerEvents: 'none',
                  fontWeight: 700,
                  maxWidth: 48,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  border: '1px solid rgba(251, 191, 36, 0.4)',
                }}>
                  📁 {asset.folder}
                </span>
              )}

              {/* DELETE */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemoveAsset(asset.id);
                }}
                style={{
                  position: 'absolute',
                  top: 2,
                  right: 2,
                  background: 'rgba(0,0,0,0.75)',
                  color: '#ff6b6b',
                  border: 'none',
                  borderRadius: 2,
                  fontSize: 10,
                  cursor: 'pointer',
                  padding: '1px 4px',
                  lineHeight: 1,
                  zIndex: 3,
                }}
                title="Remove asset"
              >
                ✕
              </button>

              {/* ── SYNCHRO-VOX SLOT TAGS ── */}
              <div style={{
                position: 'absolute',
                bottom: 2,
                left: 2,
                right: 2,
                display: 'flex',
                flexWrap: 'wrap',
                gap: 2,
                zIndex: 3,
              }}>
                {visibleSlots.map(({ key, label, color }) => {
                  const isActive = puppetSlots?.[key] === asset.id;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSlotToggle(key, asset.id);
                      }}
                      title={`Tag as ${label} mouth shape`}
                      style={{
                        background: isActive ? color : 'rgba(0,0,0,0.75)',
                        color: '#fff',
                        border: isActive ? `1px solid ${color}` : '1px solid rgba(255,255,255,0.1)',
                        borderRadius: 2,
                        fontSize: 6,
                        padding: '1px 3px',
                        cursor: 'pointer',
                        fontWeight: 800,
                        fontFamily: 'var(--font-mono, monospace)',
                        letterSpacing: 0.3,
                        lineHeight: 1.4,
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        }))}
      </div>

      {/* ── SYNCHRO-VOX PUPPET PANEL ── */}
      <div style={{
        borderTop: '1px solid var(--border-dim)',
        paddingTop: 8,
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}>
        {/* Synchro-Vox Controls: Mode switcher + Live/Off toggle + Display mode toggle */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 9, color: 'var(--accent-orange, #ff6b00)', fontFamily: 'var(--font-mono)', fontWeight: 800 }}>
              🗣 SYNCHRO-VOX
            </span>
            <button
              onClick={() => setPuppetEnabled?.(!puppetEnabled)}
              style={{
                padding: '2px 6px',
                borderRadius: 3,
                border: puppetEnabled ? '1px solid #10b981' : '1px solid var(--border-dim)',
                backgroundColor: puppetEnabled ? 'rgba(16,185,129,0.2)' : 'transparent',
                color: puppetEnabled ? '#10b981' : 'var(--text-dim)',
                fontSize: 8,
                fontWeight: 800,
                cursor: 'pointer',
                fontFamily: 'var(--font-mono)',
              }}
              title={puppetEnabled ? 'Lip-sync is ACTIVE (audio drives mouth shapes)' : 'Lip-sync is BYPASSED (shows selected photos cleanly)'}
            >
              {puppetEnabled ? '● LIVE' : '○ OFF'}
            </button>
            <a
              href={GOOGLE_FLOW_SYNCRO_VOX_URL}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                padding: '2px 5px',
                borderRadius: 3,
                border: '1px solid rgba(96, 165, 250, 0.45)',
                backgroundColor: 'rgba(37, 99, 235, 0.2)',
                color: '#93c5fd',
                fontSize: 8,
                fontWeight: 800,
                textDecoration: 'none',
                fontFamily: 'var(--font-mono)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
              }}
              title="Open Google Flow Syncro-Vox Tool in a new tab"
            >
              <span>FLOW</span>
              <span style={{ fontSize: 7 }}>↗</span>
            </a>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            {/* Display mode: Overlay (Synchro-Vox over face) vs Swap (full frame) */}
            <button
              onClick={() => setPuppetDisplayMode?.(puppetDisplayMode === 'swap' ? 'overlay' : 'swap')}
              style={{
                padding: '2px 6px',
                borderRadius: 3,
                border: '1px solid var(--border-dim)',
                backgroundColor: 'rgba(255,255,255,0.06)',
                color: puppetDisplayMode === 'overlay' ? 'var(--accent-cyan, #00e5ff)' : '#c084fc',
                fontSize: 8,
                fontWeight: 800,
                cursor: 'pointer',
                fontFamily: 'var(--font-mono)',
              }}
              title={puppetDisplayMode === 'overlay' ? 'OVERLAY: Mouth animates on top of selected photo (Classic Synchro-Vox)' : 'SWAP: Mouth replaces full frame'}
            >
              {puppetDisplayMode === 'overlay' ? '🎭 OVERLAY' : '🔀 SWAP'}
            </button>

            {/* Mask & Placement Settings Button */}
            <button
              type="button"
              onClick={() => setIsMaskPanelOpen((v) => !v)}
              style={{
                padding: '2px 6px',
                borderRadius: 3,
                border: isMaskPanelOpen ? '1px solid #00e5ff' : '1px solid var(--border-dim)',
                backgroundColor: isMaskPanelOpen ? 'rgba(0, 229, 255, 0.2)' : 'rgba(255, 255, 255, 0.06)',
                color: isMaskPanelOpen ? '#00e5ff' : 'var(--text-primary)',
                fontSize: 8,
                fontWeight: 800,
                cursor: 'pointer',
                fontFamily: 'var(--font-mono)',
              }}
              title="Open Mouth Mask, Lip Zoom & Alignment Controls"
            >
              🎭 MASK {isMaskPanelOpen ? '▲' : '▼'}
            </button>

            {/* 2 / 4 / 8 sprite mode */}
            {['2', '4', '8'].map((m) => (
              <button
                key={m}
                onClick={() => setPuppetMode(m)}
                style={{
                  padding: '2px 5px',
                  borderRadius: 3,
                  border: puppetMode === m
                    ? '1px solid var(--accent-orange, #ff6b00)'
                    : '1px solid var(--border-dim)',
                  backgroundColor: puppetMode === m ? 'rgba(255,107,0,0.2)' : 'transparent',
                  color: puppetMode === m ? 'var(--accent-orange, #ff6b00)' : 'var(--text-dim)',
                  fontSize: 8,
                  fontWeight: 700,
                  cursor: 'pointer',
                  fontFamily: 'var(--font-mono)',
                }}
                title={`${m}-sprite mouth set`}
              >
                {m}
              </button>
            ))}

            {/* Quick Auto-Assign Visemes Button */}
            <button
              type="button"
              onClick={handleAutoAssignVisemes}
              style={{
                padding: '2px 5px',
                borderRadius: 3,
                border: '1px solid var(--accent-orange, #ff6b00)',
                backgroundColor: 'rgba(255,107,0,0.18)',
                color: 'var(--accent-orange, #ff6b00)',
                fontSize: 8,
                fontWeight: 800,
                cursor: 'pointer',
                fontFamily: 'var(--font-mono)',
              }}
              title="Auto-tag REST, OPEN, NARROW, WIDE phonemes from Synchro-Vox face collection"
            >
              ⚡ AUTO-TAG
            </button>
          </div>
        </div>

        {/* ── MOUTH MASK & ALIGNMENT CONTROLS ── */}
        {isMaskPanelOpen && (
          <div style={{
            backgroundColor: 'rgba(0, 229, 255, 0.05)',
            border: '1px solid rgba(0, 229, 255, 0.35)',
            borderRadius: 5,
            padding: '8px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 9, fontWeight: 800, color: '#00e5ff', fontFamily: 'var(--font-mono)' }}>
                👄 MASK SHAPE & ALIGNMENT
              </span>
              <button
                type="button"
                onClick={() => setPuppetMask?.((prev) => ({ ...prev, showGuides: !prev.showGuides }))}
                style={{
                  background: puppetMask?.showGuides ? '#00e5ff' : 'rgba(0,0,0,0.5)',
                  color: puppetMask?.showGuides ? '#000' : '#00e5ff',
                  border: '1px solid #00e5ff',
                  borderRadius: 3,
                  padding: '2px 6px',
                  fontSize: 7.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                  fontFamily: 'var(--font-mono)',
                }}
                title="Toggle on-screen drag guide reticle on canvas"
              >
                {puppetMask?.showGuides ? '🎯 GUIDES: ON' : '🎯 GUIDES: OFF'}
              </button>
            </div>

            {/* Mask Shape Selector */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ fontSize: 8, color: 'var(--text-dim)', width: 45 }}>SHAPE:</span>
              {[
                { id: 'ellipse', label: '( ) ELLIPSE' },
                { id: 'feather_box', label: '[ ] BOX' },
                { id: 'circle', label: '◯ CIRCLE' },
                { id: 'none', label: 'FULL' },
              ].map(({ id, label }) => {
                const active = (puppetMask?.shape || 'ellipse') === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setPuppetMask?.((prev) => ({ ...prev, shape: id }))}
                    style={{
                      flex: 1,
                      background: active ? '#00e5ff' : 'rgba(0,0,0,0.4)',
                      color: active ? '#000' : 'var(--text-dim)',
                      border: `1px solid ${active ? '#00e5ff' : 'var(--border-dim)'}`,
                      borderRadius: 2,
                      padding: '2px 4px',
                      fontSize: 7.5,
                      fontWeight: active ? 800 : 600,
                      cursor: 'pointer',
                      fontFamily: 'var(--font-mono)',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {/* Sliders */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {/* Position X */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 8 }}>
                <span style={{ width: 62, color: 'var(--text-dim)' }}>↔ HORIZ (X):</span>
                <input
                  type="range"
                  min="5"
                  max="95"
                  value={puppetMask?.posX ?? 50}
                  onChange={(e) => setPuppetMask?.((prev) => ({ ...prev, posX: Number(e.target.value) }))}
                  style={{ flex: 1, accentColor: '#00e5ff' }}
                />
                <span style={{ width: 28, textAlign: 'right', fontFamily: 'monospace' }}>
                  {puppetMask?.posX ?? 50}%
                </span>
              </div>

              {/* Position Y */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 8 }}>
                <span style={{ width: 62, color: 'var(--text-dim)' }}>↕ VERT (Y):</span>
                <input
                  type="range"
                  min="5"
                  max="95"
                  value={puppetMask?.posY ?? 22}
                  onChange={(e) => setPuppetMask?.((prev) => ({ ...prev, posY: Number(e.target.value) }))}
                  style={{ flex: 1, accentColor: '#00e5ff' }}
                />
                <span style={{ width: 28, textAlign: 'right', fontFamily: 'monospace' }}>
                  {puppetMask?.posY ?? 22}%
                </span>
              </div>

              {/* Scale / Size */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 8 }}>
                <span style={{ width: 62, color: 'var(--text-dim)' }}>🔍 SCALE:</span>
                <input
                  type="range"
                  min="0.4"
                  max="2.5"
                  step="0.05"
                  value={puppetMask?.scale ?? 1.0}
                  onChange={(e) => setPuppetMask?.((prev) => ({ ...prev, scale: Number(e.target.value) }))}
                  style={{ flex: 1, accentColor: '#00e5ff' }}
                />
                <span style={{ width: 28, textAlign: 'right', fontFamily: 'monospace' }}>
                  {(puppetMask?.scale ?? 1.0).toFixed(2)}x
                </span>
              </div>

              {/* Lip Crop Zoom (zooms into source mouth) */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 8 }}>
                <span style={{ width: 62, color: 'var(--text-dim)' }}>💋 LIP ZOOM:</span>
                <input
                  type="range"
                  min="1.0"
                  max="3.5"
                  step="0.1"
                  value={puppetMask?.cropZoom ?? 2.2}
                  onChange={(e) => setPuppetMask?.((prev) => ({ ...prev, cropZoom: Number(e.target.value) }))}
                  style={{ flex: 1, accentColor: '#ff6b00' }}
                />
                <span style={{ width: 28, textAlign: 'right', fontFamily: 'monospace' }}>
                  {(puppetMask?.cropZoom ?? 2.2).toFixed(1)}x
                </span>
              </div>

              {/* Soft Edge Feather */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 8 }}>
                <span style={{ width: 62, color: 'var(--text-dim)' }}>🫧 FEATHER:</span>
                <input
                  type="range"
                  min="5"
                  max="45"
                  value={puppetMask?.feather ?? 22}
                  onChange={(e) => setPuppetMask?.((prev) => ({ ...prev, feather: Number(e.target.value) }))}
                  style={{ flex: 1, accentColor: '#00e5ff' }}
                />
                <span style={{ width: 28, textAlign: 'right', fontFamily: 'monospace' }}>
                  {puppetMask?.feather ?? 22}%
                </span>
              </div>
            </div>

            {/* Presets */}
            <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', marginTop: 2 }}>
              <button
                type="button"
                onClick={() => setPuppetMask?.((prev) => ({
                  ...prev,
                  posX: 50,
                  posY: 22,
                  scale: 1.0,
                  width: 34,
                  height: 22,
                  shape: 'ellipse',
                  feather: 22,
                  cropZoom: 2.2,
                  cropY: 62,
                }))}
                style={{
                  background: 'rgba(255,107,0,0.18)',
                  border: '1px solid #ff6b00',
                  color: '#ff6b00',
                  borderRadius: 2,
                  padding: '2px 5px',
                  fontSize: 7.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                  fontFamily: 'monospace',
                }}
              >
                👄 SYNCHRO-VOX
              </button>
              <button
                type="button"
                onClick={() => setPuppetMask?.((prev) => ({
                  ...prev,
                  posX: 50,
                  posY: 20,
                  scale: 0.9,
                  width: 30,
                  height: 20,
                  shape: 'ellipse',
                  feather: 8,
                  cropZoom: 2.0,
                  cropY: 60,
                }))}
                style={{
                  background: 'rgba(0, 229, 255, 0.15)',
                  border: '1px solid #00e5ff',
                  color: '#00e5ff',
                  borderRadius: 2,
                  padding: '2px 5px',
                  fontSize: 7.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                  fontFamily: 'monospace',
                }}
              >
                📺 CLUTCH CARGO
              </button>
              <button
                type="button"
                onClick={() => setPuppetMask?.((prev) => ({
                  ...prev,
                  posX: 50,
                  posY: 24,
                  scale: 1.15,
                  width: 42,
                  height: 24,
                  shape: 'ellipse',
                  feather: 28,
                  cropZoom: 2.4,
                  cropY: 62,
                }))}
                style={{
                  background: 'rgba(168, 85, 247, 0.18)',
                  border: '1px solid #a855f7',
                  color: '#c084fc',
                  borderRadius: 2,
                  padding: '2px 5px',
                  fontSize: 7.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                  fontFamily: 'monospace',
                }}
              >
                🐶 CONAN HEAD
              </button>
              <button
                type="button"
                onClick={() => setPuppetMask?.((prev) => ({
                  ...prev,
                  posX: 50,
                  posY: 22,
                  scale: 1.0,
                  width: 34,
                  height: 22,
                  shape: 'ellipse',
                  feather: 22,
                  cropZoom: 2.2,
                  cropY: 62,
                  showGuides: false,
                }))}
                style={{
                  background: 'rgba(255,255,255,0.08)',
                  border: '1px solid var(--border-dim)',
                  color: 'var(--text-dim)',
                  borderRadius: 2,
                  padding: '2px 5px',
                  fontSize: 7.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  fontFamily: 'monospace',
                }}
              >
                ↺ RESET
              </button>
            </div>
          </div>
        )}

        {/* Mouth phoneme thumbnail grid */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: puppetMode === '8' ? 'repeat(4, 1fr)' : puppetMode === '4' ? 'repeat(4, 1fr)' : 'repeat(2, 1fr)',
          gap: 5,
          marginTop: 2,
        }}>
          {visibleSlots.map(({ key, label, color }) => {
            const assignedId = puppetSlots?.[key];
            const assignedAsset = assets?.find((a) => a.id === assignedId);
            const isSpeaking = activeSlot === key && isPlaying && puppetEnabled;

            return (
              <div
                key={key}
                onClick={() => {
                  if (assignedAsset) {
                    const idx = assets.findIndex((a) => a.id === assignedId);
                    if (idx >= 0) onSelectAsset(idx);
                  } else if (selectedAssetIndex !== undefined && assets[selectedAssetIndex]) {
                    handleSlotToggle(key, assets[selectedAssetIndex].id);
                  }
                }}
                title={
                  assignedAsset
                    ? `${label}: ${assignedAsset.name} (Click to preview)`
                    : `${label}: Empty (Select an image above & click here to assign)`
                }
                style={{
                  position: 'relative',
                  aspectRatio: '1',
                  borderRadius: 4,
                  overflow: 'hidden',
                  backgroundColor: assignedAsset ? '#000' : 'rgba(0,0,0,0.3)',
                  border: isSpeaking
                    ? '2px solid #fff'
                    : assignedAsset
                      ? `2px solid ${color}`
                      : `1px dashed ${color}66`,
                  boxShadow: isSpeaking
                    ? `0 0 10px ${color}, 0 0 4px #fff`
                    : assignedAsset
                      ? `0 0 5px ${color}44`
                      : 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  transition: 'all 0.1s ease',
                }}
              >
                {assignedAsset ? (
                  <img
                    src={assignedAsset.url}
                    alt={label}
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
                    <span style={{ fontSize: 9, color: `${color}aa`, fontWeight: 800, lineHeight: 1 }}>+</span>
                    <span style={{ fontSize: 7, color: `${color}aa`, fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
                      {label}
                    </span>
                  </div>
                )}

                {/* Badge */}
                <span style={{
                  position: 'absolute',
                  bottom: 2,
                  left: 2,
                  background: isSpeaking ? '#fff' : color,
                  color: isSpeaking ? '#000' : '#fff',
                  fontSize: 6,
                  fontWeight: 900,
                  padding: '1px 3px',
                  borderRadius: 2,
                  fontFamily: 'var(--font-mono, monospace)',
                  pointerEvents: 'none',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.7)',
                }}>
                  {label}
                </span>

                {/* Unassign button */}
                {assignedAsset && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSlotToggle(key, assignedId);
                    }}
                    style={{
                      position: 'absolute',
                      top: 1,
                      right: 1,
                      background: 'rgba(0,0,0,0.8)',
                      color: '#ff6b6b',
                      border: 'none',
                      borderRadius: 2,
                      fontSize: 8,
                      cursor: 'pointer',
                      padding: '1px 3px',
                      lineHeight: 1,
                    }}
                    title={`Unassign ${label}`}
                  >
                    ✕
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div style={{ fontSize: 8, color: 'var(--text-dim)', lineHeight: 1.4 }}>
          Click any photo to bring it into view. Tag mouth shapes below to lip-sync.
        </div>

        {/* ── GOOGLE FLOW SYNCRO-VOX TOOL ── */}
        <div
          style={{
            marginTop: 4,
            padding: '8px 9px',
            backgroundColor: 'rgba(37, 99, 235, 0.12)',
            border: '1px solid rgba(96, 165, 250, 0.35)',
            borderRadius: 5,
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            boxShadow: '0 0 10px rgba(37, 99, 235, 0.15)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span style={{ fontSize: 11 }}>⚡</span>
              <span style={{ fontSize: 9, fontWeight: 800, color: '#93c5fd', fontFamily: 'var(--font-mono)' }}>
                GOOGLE FLOW TOOL
              </span>
            </div>
            <span style={{ fontSize: 7, color: '#bfdbfe', fontWeight: 800, padding: '1px 5px', backgroundColor: 'rgba(37, 99, 235, 0.35)', borderRadius: 2 }}>
              SYNCRO-VOX
            </span>
          </div>

          <div style={{ fontSize: 8, color: '#cbd5e1', lineHeight: 1.35 }}>
            Create & prep talking mouth shapes and puppet sprites in Google Flow:
          </div>

          <a
            href={GOOGLE_FLOW_SYNCRO_VOX_URL}
            target="_blank"
            rel="noopener noreferrer"
            title="Open Google Flow Syncro-Vox Tool in new tab"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              padding: '6px 10px',
              backgroundColor: '#2563eb',
              color: '#ffffff',
              fontSize: 9,
              fontWeight: 800,
              fontFamily: 'var(--font-mono)',
              borderRadius: 3,
              textDecoration: 'none',
              letterSpacing: 0.5,
              boxShadow: '0 0 10px rgba(37, 99, 235, 0.45)',
              transition: 'background-color 0.15s ease',
            }}
          >
            <span>OPEN FLOW SYNCRO-VOX</span>
            <span>↗</span>
          </a>
        </div>
      </div>

      {/* ── LIGHTBOX MODAL ── */}
      {lightboxIndex != null && assets[lightboxIndex] && (
        <div
          onClick={() => setLightboxIndex(null)}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.88)',
            zIndex: 9999,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            backdropFilter: 'blur(8px)',
            padding: 20,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'relative',
              maxWidth: '85vw',
              maxHeight: '82vh',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              backgroundColor: '#0d0d12',
              border: '1px solid var(--border-bright)',
              borderRadius: 8,
              padding: 12,
              boxShadow: '0 0 32px rgba(0,0,0,0.9)',
            }}
          >
            {/* Header */}
            <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 10 }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-orange)', fontFamily: 'var(--font-mono)' }}>
                #{lightboxIndex + 1} · {assets[lightboxIndex].name}
              </span>
              <button
                type="button"
                onClick={() => setLightboxIndex(null)}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#fff',
                  fontSize: 16,
                  cursor: 'pointer',
                  lineHeight: 1,
                  padding: '2px 6px',
                }}
                title="Close (Esc)"
              >
                ✕
              </button>
            </div>

            {/* Media */}
            <div style={{ maxWidth: '80vw', maxHeight: '65vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {(assets[lightboxIndex].mediaType === 'video' || assets[lightboxIndex].url?.endsWith('.webm') || assets[lightboxIndex].url?.endsWith('.mp4')) ? (
                <video
                  src={assets[lightboxIndex].url}
                  controls
                  autoPlay
                  loop
                  muted
                  playsInline
                  style={{ maxWidth: '100%', maxHeight: '65vh', borderRadius: 4 }}
                />
              ) : (
                <img
                  src={assets[lightboxIndex].url}
                  alt=""
                  style={{ maxWidth: '100%', maxHeight: '65vh', objectFit: 'contain', borderRadius: 4 }}
                />
              )}
            </div>

            {/* Navigation footer */}
            <div style={{ display: 'flex', gap: 12, marginTop: 10, alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => setLightboxIndex((curr) => (curr > 0 ? curr - 1 : assets.length - 1))}
                style={{
                  background: 'var(--bg-panel-alt)',
                  border: '1px solid var(--border-mid)',
                  color: '#fff',
                  borderRadius: 4,
                  padding: '4px 12px',
                  fontSize: 11,
                  cursor: 'pointer',
                  fontWeight: 700,
                }}
                title="Previous (Left Arrow)"
              >
                ◀ PREV
              </button>
              <span style={{ fontSize: 10, color: 'var(--text-dim)', fontFamily: 'var(--font-mono)' }}>
                {lightboxIndex + 1} / {assets.length}
              </span>
              <button
                type="button"
                onClick={() => setLightboxIndex((curr) => (curr < assets.length - 1 ? curr + 1 : 0))}
                style={{
                  background: 'var(--bg-panel-alt)',
                  border: '1px solid var(--border-mid)',
                  color: '#fff',
                  borderRadius: 4,
                  padding: '4px 12px',
                  fontSize: 11,
                  cursor: 'pointer',
                  fontWeight: 700,
                }}
                title="Next (Right Arrow)"
              >
                NEXT ▶
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}