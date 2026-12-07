import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../services/app_update_service.dart';

const _accentBlue = Color(0xFF1E6BFF);
const _ink = Color(0xFF17162A);
const _bg = Color(0xFFF6F7FB);
const _muted = Color(0xFF777487);
const _cardBg = Colors.white;
const _cardBorder = Color(0xFFE4E6F0);
const _successGreen = Color(0xFF16A34A);
const _errorRed = Color(0xFFDC2626);

class UpdateScreen extends StatefulWidget {
  const UpdateScreen({
    super.key,
    required this.onBack,
    this.initialRelease,
  });

  final ValueChanged<JengaBizRelease?> onBack;
  final JengaBizRelease? initialRelease;

  @override
  State<UpdateScreen> createState() => _UpdateScreenState();
}

class _UpdateScreenState extends State<UpdateScreen>
    with WidgetsBindingObserver, TickerProviderStateMixin {
  String _installedVersion = '…';
  JengaBizRelease? _release;
  String? _apkPath;
  String? _error;
  double? _downloadProgress;
  bool _downloadPaused = false;
  bool _checking = true;
  bool _canInstall = false;
  bool _installing = false;
  Timer? _bgPollTimer;

  bool get _isDownloading => _downloadProgress != null;
  bool get _isUpToDate => !_checking && _release == null && _error == null;
  bool get _hasUpdate => _release != null;

  late final AnimationController _pulseCtrl;
  late final AnimationController _spinCtrl;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _pulseCtrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1400),
    )..repeat(reverse: true);
    _spinCtrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1200),
    )..repeat();
    unawaited(_refresh());
  }

  @override
  void dispose() {
    _bgPollTimer?.cancel();
    _pulseCtrl.dispose();
    _spinCtrl.dispose();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(_refreshInstallPermission());
      final release = _release;
      if (release != null) {
        unawaited(_syncBackgroundDownload(release));
      }
    }
  }

  Future<void> _refreshInstallPermission() async {
    final canInstall = await AppUpdateService.instance.canInstallPackages();
    if (mounted) setState(() => _canInstall = canInstall);
  }

  Future<void> _refresh() async {
    if (mounted) {
      setState(() {
        _checking = true;
        _error = null;
      });
    }
    try {
      final latestRelease = widget.initialRelease == null
          ? AppUpdateService.instance.latestRelease()
          : Future<JengaBizRelease?>.value(widget.initialRelease);
      final results = await Future.wait<Object?>([
        AppUpdateService.instance.installedAppInfo(),
        latestRelease,
        AppUpdateService.instance.canInstallPackages(),
      ]);
      final info = results[0] as Map<String, dynamic>;
      final latest = (results[1] as JengaBizRelease?) ?? widget.initialRelease;
      final canInstall = results[2] as bool;
      final currentVersionCode = _asInt(info['versionCode']);
      final currentVersion = info['versionName']?.toString() ?? 'Unknown';
      if (!mounted) return;
      final resolvedRelease = latest != null &&
              (currentVersionCode == null ||
                  latest.versionCode > currentVersionCode)
          ? latest
          : null;
      setState(() {
        _installedVersion = currentVersion;
        _release = resolvedRelease;
        _canInstall = canInstall;
        _checking = false;
      });
      if (resolvedRelease != null) {
        await _syncBackgroundDownload(resolvedRelease);
      }
    } on Object {
      if (!mounted) return;
      setState(() {
        _release = widget.initialRelease;
        _checking = false;
        _error = 'Could not check for updates. Please check your internet connection.';
      });
      if (widget.initialRelease != null) {
        await _syncBackgroundDownload(widget.initialRelease!);
      }
    }
  }

  Future<void> _syncBackgroundDownload(
    JengaBizRelease release, {
    bool autoInstallOnFinish = false,
  }) async {
    final bg = await AppUpdateService.instance.backgroundDownloadStatus(release);
    if (!mounted || bg == null) return;
    switch (bg.phase) {
      case BackgroundDownloadPhase.completed:
        _bgPollTimer?.cancel();
        _bgPollTimer = null;
        if (bg.verifiedPath != null) {
          setState(() {
            _apkPath = bg.verifiedPath;
            _downloadProgress = null;
            _downloadPaused = false;
            _error = null;
          });
          if (autoInstallOnFinish && !_installing) {
            await _launchVerifiedInstaller(bg.verifiedPath!);
          }
        }
        break;
      case BackgroundDownloadPhase.running:
      case BackgroundDownloadPhase.paused:
        setState(() {
          _downloadProgress = bg.progress;
          _downloadPaused = bg.phase == BackgroundDownloadPhase.paused;
          _error = null;
        });
        _ensureBackgroundPolling(release,
            autoInstallOnFinish: autoInstallOnFinish);
        break;
      case BackgroundDownloadPhase.failed:
        _bgPollTimer?.cancel();
        _bgPollTimer = null;
        setState(() {
          _downloadProgress = null;
          _downloadPaused = false;
          _error = bg.errorMessage ??
              'Could not download the update. Check your connection and try again.';
        });
        break;
      case BackgroundDownloadPhase.idle:
        _bgPollTimer?.cancel();
        _bgPollTimer = null;
        if (_downloadProgress != null) {
          setState(() {
            _downloadProgress = null;
            _downloadPaused = false;
          });
        }
        break;
    }
  }

  void _ensureBackgroundPolling(
    JengaBizRelease release, {
    required bool autoInstallOnFinish,
  }) {
    if (_bgPollTimer?.isActive == true) return;
    _bgPollTimer = Timer.periodic(const Duration(milliseconds: 500), (_) {
      if (!mounted) {
        _bgPollTimer?.cancel();
        _bgPollTimer = null;
        return;
      }
      unawaited(_syncBackgroundDownload(
        release,
        autoInstallOnFinish: autoInstallOnFinish,
      ));
    });
  }

  Future<void> _launchVerifiedInstaller(String apkPath) async {
    try {
      setState(() => _installing = true);
      await AppUpdateService.instance.installApk(apkPath);
    } on PlatformException catch (error) {
      if (mounted) {
        setState(() {
          _installing = false;
          _error = error.code == 'install_permission_required'
              ? 'Allow JengaBiz to install updates in Settings, then tap Install.'
              : 'Could not start the installer. Please try again.';
        });
      }
      await _refreshInstallPermission();
    } on Object {
      if (mounted) {
        setState(() {
          _installing = false;
          _error = 'Something went wrong. Please try again.';
        });
      }
    }
  }

  int? _asInt(Object? value) {
    if (value is int) return value;
    if (value is num) return value.toInt();
    return int.tryParse(value?.toString() ?? '');
  }

  Future<void> _allowInstall() async {
    setState(() => _error = null);
    try {
      await AppUpdateService.instance.openInstallSettings();
    } on Object {
      if (mounted) {
        setState(() => _error = 'Could not open install settings.');
      }
    }
  }

  Future<void> _installUpdate() async {
    final release = _release;
    if (release == null || _isDownloading || _installing) return;
    setState(() => _error = null);

    if (!_canInstall) {
      await _allowInstall();
      return;
    }

    try {
      var apkPath = _apkPath;
      if (apkPath == null) {
        setState(() {
          _downloadProgress = 0;
          _downloadPaused = false;
        });
        final bg =
            await AppUpdateService.instance.startBackgroundDownload(release);
        if (!mounted) return;
        if (bg != null) {
          if (bg.phase == BackgroundDownloadPhase.completed &&
              bg.verifiedPath != null) {
            setState(() {
              _apkPath = bg.verifiedPath;
              _downloadProgress = null;
              _downloadPaused = false;
            });
            await _launchVerifiedInstaller(bg.verifiedPath!);
            return;
          }
          if (bg.phase == BackgroundDownloadPhase.failed) {
            setState(() {
              _downloadProgress = null;
              _downloadPaused = false;
              _error = bg.errorMessage ??
                  'Could not download the update. Check your connection and try again.';
            });
            return;
          }
          setState(() {
            _downloadProgress = bg.progress;
            _downloadPaused = bg.phase == BackgroundDownloadPhase.paused;
          });
          _ensureBackgroundPolling(release, autoInstallOnFinish: true);
          return;
        }
        apkPath = await AppUpdateService.instance.downloadAndVerify(
          release,
          onProgress: (progress) {
            if (mounted) setState(() => _downloadProgress = progress);
          },
        );
        if (!mounted) return;
        setState(() {
          _apkPath = apkPath;
          _downloadProgress = null;
        });
      }
      await _launchVerifiedInstaller(apkPath);
    } on AppUpdateException catch (error) {
      if (mounted) {
        setState(() {
          _downloadProgress = null;
          _downloadPaused = false;
          _installing = false;
          _error = error.message;
        });
      }
    } on PlatformException catch (error) {
      if (mounted) {
        setState(() {
          _installing = false;
          _error = error.code == 'install_permission_required'
              ? 'Allow JengaBiz to install updates in Settings, then tap Install.'
              : 'Could not start the installer. Please try again.';
        });
      }
      await _refreshInstallPermission();
    } on Object {
      if (mounted) {
        setState(() {
          _installing = false;
          _downloadProgress = null;
          _downloadPaused = false;
          _error = 'Something went wrong. Please try again.';
        });
      }
    }
  }

  Future<void> _onPrimaryPressed() async {
    if (_checking || _isDownloading || _installing) return;
    if (_release == null) {
      await _refresh();
    } else {
      await _installUpdate();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: _bg,
      body: SafeArea(
        child: Column(
          children: [
            _buildHeader(),
            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(20, 0, 20, 24),
                child: Column(
                  children: [
                    const SizedBox(height: 20),
                    _buildStatusCard(),
                    if (_hasUpdate) ...[
                      const SizedBox(height: 16),
                      _buildVersionCard(),
                    ],
                    if (_hasUpdate &&
                        _release!.releaseNotes.isNotEmpty) ...[
                      const SizedBox(height: 16),
                      _buildReleaseNotesCard(),
                    ],
                    if (_isDownloading) ...[
                      const SizedBox(height: 16),
                      _buildDownloadProgress(),
                    ],
                    if (_error != null) ...[
                      const SizedBox(height: 12),
                      _buildErrorBanner(),
                    ],
                    const SizedBox(height: 20),
                    _buildActionButton(),
                    if (_hasUpdate) ...[
                      const SizedBox(height: 8),
                      TextButton(
                        onPressed: () => widget.onBack(_release),
                        child: Text(
                          _isDownloading
                              ? 'Continue in background'
                              : 'Not now',
                          style: const TextStyle(
                            color: _muted,
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    ],
                    const SizedBox(height: 12),
                    const Text(
                      'Updates are verified with a SHA-256 checksum before installation.',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        color: _muted,
                        fontSize: 11,
                        height: 1.5,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  // ─── Header ───────────────────────────────────────────────────────────

  Widget _buildHeader() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 8, 8, 0),
      child: Row(
        children: [
          Image.asset(
            'assets/jengabiz_mark.png',
            width: 30,
            height: 30,
            fit: BoxFit.contain,
          ),
          const SizedBox(width: 10),
          const Text(
            'App Updates',
            style: TextStyle(
              color: _ink,
              fontSize: 17,
              fontWeight: FontWeight.w800,
            ),
          ),
          const Spacer(),
          IconButton(
            tooltip: 'Close',
            onPressed: () => widget.onBack(_release),
            icon: const Icon(Icons.close_rounded, size: 22),
          ),
        ],
      ),
    );
  }

  // ─── Status hero card ─────────────────────────────────────────────────

  Widget _buildStatusCard() {
    if (_checking) {
      return _card(
        child: Column(
          children: [
            const SizedBox(height: 8),
            _buildCheckingAnimation(),
            const SizedBox(height: 18),
            const Text(
              'Checking for updates…',
              textAlign: TextAlign.center,
              style: TextStyle(
                color: _ink,
                fontSize: 18,
                fontWeight: FontWeight.w800,
                letterSpacing: -0.3,
              ),
            ),
            const SizedBox(height: 6),
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                const Text(
                  'Connecting to secure update server',
                  style: TextStyle(
                    color: _muted,
                    fontSize: 13,
                    height: 1.5,
                  ),
                ),
                _CheckingDots(controller: _pulseCtrl),
              ],
            ),
            const SizedBox(height: 4),
          ],
        ),
      );
    }

    final IconData icon;
    final Color iconColor;
    final String title;
    final String subtitle;

    if (_isUpToDate) {
      icon = Icons.check_circle_rounded;
      iconColor = _successGreen;
      title = 'You\'re up to date';
      subtitle = 'JengaBiz $_installedVersion is the latest version.';
    } else if (_hasUpdate) {
      icon = Icons.system_update_rounded;
      iconColor = _accentBlue;
      title = 'Update available';
      subtitle = 'Version ${_release!.versionName} is ready to install.';
    } else {
      icon = Icons.wifi_off_rounded;
      iconColor = _muted;
      title = 'Could not check';
      subtitle = 'Connect to the internet and try again.';
    }

    return _card(
      child: Column(
        children: [
          const SizedBox(height: 8),
          Container(
            width: 72,
            height: 72,
            decoration: BoxDecoration(
              color: iconColor.withValues(alpha: 0.1),
              shape: BoxShape.circle,
            ),
            child: Icon(icon, size: 36, color: iconColor),
          ),
          const SizedBox(height: 16),
          Text(
            title,
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: _ink,
              fontSize: 18,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.3,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            subtitle,
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: _muted,
              fontSize: 13,
              height: 1.5,
            ),
          ),
          const SizedBox(height: 4),
        ],
      ),
    );
  }

  Widget _buildCheckingAnimation() {
    return SizedBox(
      width: 84,
      height: 84,
      child: Stack(
        alignment: Alignment.center,
        children: [
          // Outer pulsing radar ring
          AnimatedBuilder(
            animation: _pulseCtrl,
            builder: (context, _) {
              final scale = 1.0 + (_pulseCtrl.value * 0.16);
              final opacity = (0.28 - (_pulseCtrl.value * 0.20)).clamp(0.04, 0.3);
              return Container(
                width: 84 * scale,
                height: 84 * scale,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: _accentBlue.withValues(alpha: opacity),
                ),
              );
            },
          ),
          // Middle glowing border ring
          Container(
            width: 68,
            height: 68,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: _accentBlue.withValues(alpha: 0.08),
              border: Border.all(
                color: _accentBlue.withValues(alpha: 0.28),
                width: 1.5,
              ),
            ),
          ),
          // Spinning radar / sync icon inside elevated circle
          RotationTransition(
            turns: _spinCtrl,
            child: Container(
              width: 50,
              height: 50,
              decoration: const BoxDecoration(
                shape: BoxShape.circle,
                color: Colors.white,
                boxShadow: [
                  BoxShadow(
                    color: Color(0x181E6BFF),
                    blurRadius: 10,
                    offset: Offset(0, 3),
                  ),
                ],
              ),
              child: const Icon(
                Icons.sync_rounded,
                size: 26,
                color: _accentBlue,
              ),
            ),
          ),
        ],
      ),
    );
  }

  // ─── Version comparison with Redesigned 2-Arrow Line ─────────────────

  Widget _buildVersionCard() {
    final release = _release!;
    return _card(
      child: Row(
        children: [
          Expanded(
            child: _versionBadge(
              label: 'Installed',
              version: _installedVersion,
              color: _muted,
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 8),
            child: _buildTwoArrowLine(),
          ),
          Expanded(
            child: _versionBadge(
              label: 'New',
              version: release.versionName,
              color: _accentBlue,
              alignEnd: true,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildTwoArrowLine() {
    return SizedBox(
      width: 76,
      child: Stack(
        alignment: Alignment.center,
        children: [
          // Horizontal gradient connecting line
          Container(
            height: 2,
            margin: const EdgeInsets.symmetric(horizontal: 2),
            decoration: BoxDecoration(
              gradient: LinearGradient(
                colors: [
                  _cardBorder,
                  _accentBlue.withValues(alpha: 0.5),
                  _accentBlue,
                ],
              ),
              borderRadius: BorderRadius.circular(1),
            ),
          ),
          // 2-Arrow Pill Badge
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(
                color: _accentBlue.withValues(alpha: 0.28),
                width: 1.2,
              ),
              boxShadow: [
                BoxShadow(
                  color: _accentBlue.withValues(alpha: 0.12),
                  blurRadius: 6,
                  offset: const Offset(0, 2),
                ),
              ],
            ),
            child: const Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  Icons.keyboard_double_arrow_right_rounded,
                  size: 19,
                  color: _accentBlue,
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _versionBadge({
    required String label,
    required String version,
    required Color color,
    bool alignEnd = false,
  }) {
    return Column(
      crossAxisAlignment:
          alignEnd ? CrossAxisAlignment.end : CrossAxisAlignment.start,
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
          decoration: BoxDecoration(
            color: color.withValues(alpha: 0.1),
            borderRadius: BorderRadius.circular(6),
          ),
          child: Text(
            label.toUpperCase(),
            style: TextStyle(
              color: color,
              fontSize: 9,
              fontWeight: FontWeight.w800,
              letterSpacing: 0.6,
            ),
          ),
        ),
        const SizedBox(height: 6),
        Text(
          version,
          style: TextStyle(
            color: color == _muted ? _ink : color,
            fontSize: 16,
            fontWeight: FontWeight.w800,
          ),
        ),
      ],
    );
  }

  // ─── Release notes ────────────────────────────────────────────────────

  Widget _buildReleaseNotesCard() {
    final notes = _release!.releaseNotes;
    return _card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Row(
            children: [
              Icon(Icons.new_releases_rounded, size: 16, color: _accentBlue),
              SizedBox(width: 6),
              Text(
                'What\'s new',
                style: TextStyle(
                  color: _ink,
                  fontSize: 14,
                  fontWeight: FontWeight.w800,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          ...notes.take(6).map(
                (note) => Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Padding(
                        padding: EdgeInsets.only(top: 6),
                        child: _Dot(),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Text(
                          note,
                          style: const TextStyle(
                            color: _muted,
                            fontSize: 13,
                            height: 1.5,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
        ],
      ),
    );
  }

  // ─── Download progress ────────────────────────────────────────────────

  Widget _buildDownloadProgress() {
    final pct = ((_downloadProgress ?? 0) * 100).round();
    return _card(
      child: Column(
        children: [
          Row(
            children: [
              Expanded(
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(6),
                  child: LinearProgressIndicator(
                    value: _downloadProgress,
                    minHeight: 8,
                    valueColor:
                        const AlwaysStoppedAnimation<Color>(_accentBlue),
                    backgroundColor: _accentBlue.withValues(alpha: 0.1),
                  ),
                ),
              ),
              const SizedBox(width: 12),
              Text(
                '$pct%',
                style: const TextStyle(
                  color: _ink,
                  fontSize: 14,
                  fontWeight: FontWeight.w800,
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            _downloadPaused
                ? 'Download paused in background — waiting for network…'
                : _downloadProgress == null || _downloadProgress == 0
                    ? 'Preparing background download…'
                    : pct >= 100
                        ? 'Verifying checksum…'
                        : 'Downloading in background — continues even if you exit the app.',
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: _muted,
              fontSize: 12,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }

  // ─── Error banner ─────────────────────────────────────────────────────

  Widget _buildErrorBanner() {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: _errorRed.withValues(alpha: 0.06),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: _errorRed.withValues(alpha: 0.15)),
      ),
      child: Row(
        children: [
          const Icon(Icons.error_outline_rounded, size: 18, color: _errorRed),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              _error!,
              style: const TextStyle(
                color: _errorRed,
                fontSize: 12,
                height: 1.4,
              ),
            ),
          ),
        ],
      ),
    );
  }

  // ─── CTA Button ───────────────────────────────────────────────────────

  Widget _buildActionButton() {
    final String label;
    final bool busy = _checking || _isDownloading || _installing;

    if (_checking) {
      label = 'Checking…';
    } else if (_isDownloading) {
      label = 'Downloading…';
    } else if (_installing) {
      label = 'Installing…';
    } else if (_hasUpdate && !_canInstall) {
      label = 'Allow app installs';
    } else if (_apkPath != null) {
      label = 'Install update';
    } else if (_hasUpdate) {
      label = 'Download & install';
    } else {
      label = 'Check again';
    }

    return SizedBox(
      width: double.infinity,
      height: 50,
      child: FilledButton(
        onPressed: busy ? null : _onPrimaryPressed,
        style: FilledButton.styleFrom(
          backgroundColor: _accentBlue,
          disabledBackgroundColor: _accentBlue.withValues(alpha: 0.5),
          foregroundColor: Colors.white,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
          ),
        ),
        child: busy
            ? const SizedBox(
                width: 20,
                height: 20,
                child: CircularProgressIndicator(
                  strokeWidth: 2.5,
                  color: Colors.white,
                ),
              )
            : Text(
                label,
                style: const TextStyle(
                  fontWeight: FontWeight.w800,
                  fontSize: 15,
                ),
              ),
      ),
    );
  }

  // ─── Shared card wrapper ──────────────────────────────────────────────

  Widget _card({required Widget child}) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: _cardBg,
        border: Border.all(color: _cardBorder),
        borderRadius: BorderRadius.circular(16),
      ),
      child: child,
    );
  }
}

// ─── Tiny dot widget for release notes ─────────────────────────────────

class _Dot extends StatelessWidget {
  const _Dot();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 5,
      height: 5,
      decoration: const BoxDecoration(
        color: _accentBlue,
        shape: BoxShape.circle,
      ),
    );
  }
}

// ─── Pulsating dots for checking animation ─────────────────────────────

class _CheckingDots extends StatelessWidget {
  const _CheckingDots({required this.controller});
  final AnimationController controller;

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: controller,
      builder: (context, _) {
        final val = controller.value;
        return Row(
          mainAxisSize: MainAxisSize.min,
          children: List.generate(3, (i) {
            final delay = i * 0.25;
            final dotVal = ((val + delay) % 1.0);
            final opacity = (0.25 + dotVal * 0.75).clamp(0.2, 1.0);
            return Container(
              margin: const EdgeInsets.symmetric(horizontal: 1.5),
              width: 3.5,
              height: 3.5,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: _accentBlue.withValues(alpha: opacity),
              ),
            );
          }),
        );
      },
    );
  }
}
