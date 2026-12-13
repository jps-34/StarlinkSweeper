/*
 * StarlinkSweeperMaskEngine.js
 * Copyright (c) 2026 Jacques Pouyaud.
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Free software under the GNU General Public License, version 3 or (at your
 * option) any later version, WITHOUT ANY WARRANTY; see LICENSE.
 * Code written by Claude (Anthropic), under the direction of Jacques Pouyaud.
 *
 * Masking option of StarlinkSweeper: instead of setting a whole frame aside,
 * only the pixels of its trails are set to 0 in a masked copy of the registered
 * frame, which WBPP's integration rejects (range rejection at 0 for light
 * frames). Each pixel is then integrated from the frames that are clean there.
 * The registered frames themselves are never modified.
 *
 * Per registered frame:
 *   1. detection image: mean of the channels (0 where any channel is 0);
 *   2. StarlinkSweeper's own scan (StarlinkSweeperScan, every direction), with
 *      the bins of the registration borders left out and no cap on the number
 *      of lines; candidate lines from minScore up;
 *   3. candidates grouped by direction (within groupAngle);
 *   4. along each direction, StarlinkSweeperMaskCore.detect() (ClarkeMask's
 *      core) finds every trail (each member of a train separately), its width
 *      and its ends; only the trails close to a candidate line are kept;
 *   5. rasterize() at full resolution, 0 under the mask in every channel, the
 *      masked copy saved in its own folder, a mask file and a coverage map written.
 * Between steps 4 and 5, per group: the lines of the scan are compared with
 * the other frames of the group (crossCheck); then, where the field may hold
 * the geostationary belt, each frame is searched again along the direction of
 * the belt (StarlinkSweeperMaskCore.detectAll(), as in ClarkeMask), for the
 * trails that begin or end inside the frame and the faint ones, and the lines
 * of that search are compared in turn.
 * With PixInsight 1.9.5 and later, steps 1 to 4 run on Thread objects (each
 * with a runtime of its own, rebuilt from the sources of both cores); the
 * frames are masked and saved in order in the main thread.
 *
 * Needs StarlinkSweeperScan (StarlinkSweeperCore.js) and
 * StarlinkSweeperMaskCore (StarlinkSweeperMaskCore.js) available. No #include
 * here: tools/build_pipeline_builder.py concatenates these files into the
 * pipeline builder, which WBPP evaluates as one file.
 */

var StarlinkSweeperMaskEngine = ( function()
{
   "use strict";

   var VERSION = "2.1.1";
   var NO_SWAP_FILE = 0xFFFFFFFF;    // UndoFlag_NoSwapFile
   var MASK_HINTS = "compression-codec zlib+sh";

   var DEFAULTS = {
      minScore: 18,         // candidate lines from this score up (the list of the dialog starts at 20)
      minLine: 0.10,        // shortest line searched, share of the smaller image side (reaches corners)
      groupAngle: 1.0,      // deg: candidate lines closer than this share one direction
      keepDistance: 60,     // detection-image px: trails further than this from every candidate are not masked
      margin: 4,            // full-resolution px added across each trail
      endMargin: 16,        // full-resolution px added at each end
      minSpeed: 7.5,        // arcsec/s, slowest apparent motion of a trail (half the sidereal rate): a line
                            // with both ends inside the frame is masked only when at least as long as this
                            // motion during the exposure (0 = no length check)
      edgeReach: 64,        // full-resolution px: an end closer than this to the edge of the data reaches it
      extend: true,         // follow each trail past the ends found by the detector, while it still shows
      extendK: 4,           // errors of the profile: least height of a trail followed past its ends
      extendGap: 2,         // segments without the trail bridged when it shows again beyond them
      bridge: true,         // mask the gaps between collinear pieces of one trail, so that it is continuous
      geoSpeed: 15.04,      // arcsec/s, apparent motion of a geostationary satellite (sidereal rate): a line
                            // with both ends inside the frame and at least 85% of this motion long is a whole
                            // geostationary trail, never joined to another (they line up along the Clarke belt)
      geoPass: true,        // near the geostationary belt, a second search along the direction of the belt
                            // finds the geostationary trails that begin or end inside the frame; its lines
                            // are compared with the other frames of the group like any other
      geoMaxAngle: 6,       // deg: that search covers this far on either side of the direction of the belt,
                            // where the inclined geosynchronous objects cross it
      geoAngleStep: 0.25,   // deg: step between the directions tried by that search (tilted grids of the mask
                            // core): a faint trail between two of them is seen off by up to half a step, and
                            // over a whole frame that drift takes it off its own line; the belt direction is
                            // known to about 0.1-0.2 deg only, so a coarser step makes the result depend on it
      geoCoreK: 5,          // core threshold of that search (coreK of the mask core, in units of the noise of
                            // the excess), lower than the default of the detector: the direction is known,
                            // geostationary satellites are faint and every line of the search is compared
                            // with the other frames. The search is made at the default threshold first, then
                            // at this one for the lines not found yet: at a lower threshold, a trail can be
                            // joined to a pale stretch and then show on a part of its length only (geoShare)
      geoSplit: true,       // a line of that search that shows on a part of its length only (geoShare) is cut
                            // into the pieces that show (runs of at least crossSections sections at crossK
                            // errors or more); each piece is compared alone with the other frames, and the
                            // gap between two pieces kept is masked, as between the pieces of a trail of
                            // the scan
      geoExtend: true,      // a trail of that search kept after the comparison is followed past the ends found
                            // by the detector, as the trails of the scan (extendK, extendGap)
      geoDetect: null,      // other options of that search (detectAll of the mask core; its defaults when null)
      geoTheta: null,       // direction of the belt given by the caller (normal angle, deg); null: from the
                            // astrometric solution of the group, checked against the trails found on its
                            // frames, or from those trails alone
      geoMinFrames: 3,      // without a solution: frames with trails along one direction needed to take it
      geoHeader: true,      // without a solution and without such trails: the direction from the rotation angle
                            // of the camera in the header (OBJCTROT, ROTATANG), searched as it is and mirrored
      geoHeaderSpread: 3,   // deg: header angles within this of one another (modulo 180) are one angle
      geoSpread: 1,         // deg: trails within this of one another share a direction
      geoNear: 7,           // deg: trails this near the direction of the solution (or of its mirror) confirm it
      geoShare: 0.75,       // a line of that search must stand at crossK errors or more over this share of
                            // its sections (all of them on a line of four sections or fewer)
      geoVersionK: 2.5,     // a version of a trail of that search found on another grid lengthens the trail only
                            // where what it adds past an end stands at this many errors over its local
                            // background (a stretch of noise taken for the trail running on does not)
      geoStandOut: 2.5,     // a line of that search judged part of the sky is kept when this many times as high on its
                            // frame as the median of the other frames (a faint trail on a nebula)
      geoRatio: 0.15,       // a line of that search is kept only when the other frames show less than this
                            // fraction of its height at its place (crossRatio for the lines of the scan): the
                            // search returns mostly lines that are not trails, and a satellite trail leaves
                            // nothing on the other frames
      reference: "",        // registration reference of the group: its astrometric solution is read first
      crossCheck: true,     // a line found at the same place on the other frames of the group is part of the
                            // sky, not a satellite trail: it is not masked (registered frames of one size)
      crossRatio: 0.5,      // the line is part of the sky when its height on three quarters of the other
                            // frames (lower quartile) is at least this share of its height on its frame
                            // (heights divided by each frame's brightness scale); another satellite crossing
                            // the same place on a few frames does not make it sky
      crossBelt: false,     // true: the lines found by the scan on a frame whose field may hold the
                            // geostationary belt (declination of the field from the header) are masked
                            // without comparison. false: the scan is the same everywhere, a line found at
                            // the same place on the other frames is not masked by it; near the belt, the
                            // search along its direction then judges the geostationary trails. In both
                            // cases, the lines of a frame without declination or image scale in the header
                            // are masked without comparison
      crossFrames: 24,      // frames read for the check, spread over the group
      fixedSky: true,       // what is the same on the frames of a registered group (stars, nebulae, diffraction
                            // spikes: the fixed sky, median of frames spread over the group at the scale of the
                            // scan) is removed from each frame before the scan, so that the structures of the
                            // sky do not take the places of the candidate lines. Needs the comparison with the
                            // other frames (crossCheck) and a group of skyMinFrames frames of one size;
                            // otherwise the frames are scanned as they are. A line of the scan on a saturated
                            // star is then no longer taken for a spike: it is masked only when the comparison
                            // with the other frames was made and tells it is a trail
      skyFrames: 24,        // frames read for the fixed sky, spread over the group
      skyMinFrames: 8,      // smallest group for it
      crossMinFrames: 5,    // smallest group checked (the check is skipped on fewer frames, the log says so)
      crossK: 4,            // errors of the profile: a line lower than this on its frame does not show as a
                            // thin trail there (edge of a bright area, not a satellite): not masked
      crossSection: 150,    // the line is measured on its frame in sections of this length (detection image px),
                            // each against its local background, so that a bright area along the way does not hide it
      crossSections: 2,     // sections at or above crossK needed (all of them on a shorter line)
      binning: 2,           // detection image binning (StarlinkSweeperMaskCore)
      // StarlinkSweeperMaskCore.detect options, wider than ClarkeMask's for bright low-orbit trails:
      // cores up to 40 px, wings down to 0.5 sigma, and a bend up to 12 px (detection image) from a
      // straight line (long trails across a wide field, or crossing a bright galaxy)
      detect: { maxCoreWidth: 40, edgeSigma: 0.5, maxBend: 12 },
      outputDir: "",        // masks, coverage map and reports ("" = no files)
      writeMasks: true,     // one <frame>_mask.xisf per masked frame
      dryRun: false,        // masks and reports only, no copies
      copyDir: "",          // folder of the masked copies, required unless dryRun; the frames are never modified
      noData: 0,            // value written under the masks
      lowCoverage: 0.5,     // warn where fewer than this fraction of the frames remain
      threads: null,        // detection threads: null = setting StarlinkSweeper/threads, 0 = automatic, 1 = serial
      abort: null,          // function returning true to stop between frames
      onFrame: null,        // function( result ) called after each frame
      onProgress: null,     // function() called while waiting (UI events)
      log: null             // function( text ); console by default
   };

   function options( o )
   {
      var opt = {};
      for ( var k in DEFAULTS ) opt[k] = DEFAULTS[k];
      if ( o ) for ( var k2 in o ) opt[k2] = o[k2];
      var det = {};
      for ( var d in DEFAULTS.detect ) det[d] = DEFAULTS.detect[d];
      if ( o && o.detect ) for ( var d2 in o.detect ) det[d2] = o.detect[d2];
      opt.detect = det;
      if ( !opt.log ) opt.log = function( s ) { console.writeln( "StarlinkSweeper: " + s ); console.flush(); };
      return opt;
   }

   function baseName( path )
   {
      return File.extractName( path );
   }

   function frameOptics( keywords )
   {
      // Exposure (s) and image scale (arcsec/px) from the FITS keywords of a
      // frame, or null when the exposure, the focal length or the pixel size
      // is missing. XPIXSZ is the binned pixel size for most capture programs
      // and the unbinned one for a few: multiplying by XBINNING gives the
      // larger scale of the two, hence the shorter, safer minimum length.
      var v = {};
      for ( var i = 0; i < ( keywords ? keywords.length : 0 ); ++i )
      {
         var name = String( keywords[i].name ).trim().toUpperCase();
         var x = parseFloat( String( keywords[i].value ).replace( /'/g, "" ) );
         if ( x == x && !( name in v ) )
            v[name] = x;
      }
      var t = v.EXPTIME > 0 ? v.EXPTIME : ( v.EXPOSURE > 0 ? v.EXPOSURE : 0 );
      if ( !( t > 0 && v.XPIXSZ > 0 && v.FOCALLEN > 0 ) )
         return null;
      return { exposure: t, scale: 206.265 * v.XPIXSZ * ( v.XBINNING > 1 ? v.XBINNING : 1 ) / v.FOCALLEN };
   }

   // ------------------------------------------------------------- detection
   // channelMean, readFrame, detectFrame and frameDetection also run in the
   // detection threads: they use only their arguments and the two cores.

   function frameRotation( keywords )
   {
      // Rotation angle of the camera on the sky (deg) written by the capture
      // program: {OBJCTROT, ROTATANG}, each a number or NaN, or null when the
      // header has neither. OBJCTROT is the angle asked for the target,
      // ROTATANG the angle reported by the rotator. Neither tells whether the
      // image is mirrored.
      var v = {}, names = [ "OBJCTROT", "ROTATANG" ], any = false;
      for ( var n = 0; n < names.length; ++n ) v[names[n]] = NaN;
      for ( var i = 0; i < ( keywords ? keywords.length : 0 ); ++i )
      {
         var name = String( keywords[i].name ).trim().toUpperCase();
         if ( names.indexOf( name ) < 0 || v[name] == v[name] )
            continue;
         var s = String( keywords[i].value ).replace( /'/g, "" ).trim();
         if ( /^[+-]?[0-9.]+([eE][+-]?[0-9]+)?$/.test( s ) )
         {
            v[name] = parseFloat( s );
            any = any || v[name] == v[name];
         }
      }
      return any ? v : null;
   }

   function beltZone( keywords, W, H )
   {
      // Whether the field of a frame (W x H px) may hold the geostationary
      // belt: "in", "out", or "unknown" when the declination or the image
      // scale is missing from the header. Seen from latitude lat, the belt
      // lies at the declination of a point of the equatorial plane 42164 km
      // from the centre of the Earth, seen from 6378 km from it: about -6.7
      // deg at the meridian from 43.6 deg N, nearer 0 towards the horizon.
      // Without the latitude of the site, every latitude up to 65 deg, north
      // or south, is taken.
      var kw = {};
      for ( var i = 0; i < ( keywords ? keywords.length : 0 ); ++i )
      {
         var name = String( keywords[i].name ).trim().toUpperCase();
         if ( !( name in kw ) ) kw[name] = String( keywords[i].value ).replace( /'/g, "" ).trim();
      }
      var angle = function( s )
      {
         // degrees from "12.5", "-7 41 20.96" or "+43:36:00"
         if ( s === undefined || s.length == 0 ) return NaN;
         if ( /^[+-]?[0-9.]+([eE][+-]?[0-9]+)?$/.test( s ) ) return parseFloat( s );
         var m = s.match( /^([+-])?\s*([0-9]+)[\s:]+([0-9]+)(?:[\s:]+([0-9]+(?:\.[0-9]*)?))?/ );
         if ( !m ) return NaN;
         var v = parseInt( m[2], 10 ) + parseInt( m[3], 10 ) / 60 + ( m[4] ? parseFloat( m[4] ) / 3600 : 0 );
         return m[1] == "-" ? -v : v;
      };
      var first = function( names )
      {
         for ( var n = 0; n < names.length; ++n ) { var a = angle( kw[names[n]] ); if ( a == a ) return a; }
         return NaN;
      };
      var dec = first( [ "DEC", "OBJCTDEC", "CRVAL2" ] ), lat = first( [ "SITELAT", "OBSGEO-B", "LAT-OBS" ] );
      var optics = frameOptics( keywords );
      if ( !( dec == dec && Math.abs( dec ) <= 90 ) || !optics )
         return "unknown";
      var rho = 0.5 * Math.sqrt( W * W + H * H ) * optics.scale / 3600 + 0.25;   // half diagonal of the field, deg
      var lats = [];
      if ( lat == lat && Math.abs( lat ) <= 90 ) lats.push( lat );
      else for ( var l = -65; l <= 65; l += 5 ) lats.push( l );
      var R = 6378, r = 42164, lo = Infinity, hi = -Infinity, rad = Math.PI / 180;
      for ( var k = 0; k < lats.length; ++k )
         for ( var hd = -81; hd <= 81; hd += 3 )
         {
            var x = r * Math.cos( hd * rad ) - R * Math.cos( lats[k] * rad ), y = r * Math.sin( hd * rad );
            var d = Math.atan2( -R * Math.sin( lats[k] * rad ), Math.sqrt( x * x + y * y ) ) / rad;
            lo = Math.min( lo, d ); hi = Math.max( hi, d );
         }
      return ( dec - rho <= hi && dec + rho >= lo ) ? "in" : "out";
   }

   function channelMean( img )
   {
      // Mean of the channels at full resolution; 0 where any channel is 0 or
      // NaN (registration border, pixel already masked).
      var W = img.width, H = img.height, n = W * H, nc = img.numberOfChannels;
      var sum = new Float32Array( n ), rect = new Rect( 0, 0, W, H );
      img.getSamples( sum, rect, 0 );
      if ( nc > 1 )
      {
         var d = new Float32Array( n );
         for ( var c = 1; c < nc; ++c )
         {
            img.getSamples( d, rect, c );
            for ( var i = 0; i < n; ++i )
               sum[i] = ( sum[i] == 0 || !( d[i] != 0 ) ) ? 0 : sum[i] + d[i];
         }
         for ( var j = 0; j < n; ++j )
            sum[j] = sum[j] == sum[j] ? sum[j] / nc : 0;
      }
      return sum;
   }

   function readFrame( path )
   {
      // Reads a frame without an image window (usable in a thread): the mean
      // of its channels and its size.
      var img = new Image;
      try
      {
         var f = new FileFormatInstance( new FileFormat( File.extractExtension( path ), true /*read*/, false /*write*/ ) );
         if ( f.open( path, "" ).length < 1 )
            throw new Error( "Unable to open " + path );
         try
         {
            if ( !f.readImage( img ) )
               throw new Error( "Unable to read " + path );
            var keywords = f.keywords;
         }
         finally
         {
            f.close();
         }
         return { data: channelMean( img ), width: img.width, height: img.height, optics: frameOptics( keywords ),
                  belt: beltZone( keywords, img.width, img.height ), rotation: frameRotation( keywords ) };
      }
      finally
      {
         img.free();
      }
   }

   function trailChains( trails )
   {
      // Trails of one direction: collinear trails form one chain (pieces of
      // one object). Returns {key: [indices]}.
      var n = trails.length, root = [];
      for ( var i = 0; i < n; ++i ) root.push( i );
      var find = function( i ) { while ( root[i] != i ) i = root[i] = root[root[i]]; return i; };
      for ( var a = 0; a < n; ++a )
         for ( var b = a + 1; b < n; ++b )
         {
            var ga = trails[a].geometry, gb = trails[b].geometry;
            if ( Math.abs( ga.ux * gb.uy - ga.uy * gb.ux ) > 0.035 )   // more than about 2 deg apart
               continue;
            var across = Math.abs( -( gb.x - ga.x ) * ga.uy + ( gb.y - ga.y ) * ga.ux );
            if ( across <= 0.5 * Math.max( trails[a].width, trails[b].width ) + 8 )
               root[find( b )] = find( a );
         }
      var chains = {};
      for ( var k = 0; k < n; ++k )
      {
         var r = find( k );
         ( chains[r] = chains[r] || [] ).push( k );
      }
      return chains;
   }

   function reachesEdge( img, w, h, x, y, ux, uy, reach )
   {
      // True when the point (x, y) of the detection image (w x h, coordinates
      // from its centre) is within reach px of the edge of the image or of the
      // data, walking along (ux, uy).
      var cx = w / 2 - 0.5, cy = h / 2 - 0.5;
      for ( var st = 0; st <= reach; ++st )
      {
         var xi = Math.round( x + st * ux + cx ), yi = Math.round( y + st * uy + cy );
         if ( xi < 0 || yi < 0 || xi >= w || yi >= h || !( img[yi * w + xi] != 0 ) )
            return true;
      }
      return false;
   }

   function lengthRule( trails, img, w, h, minLength, reach )
   {
      // Trails of one direction (detection image img, w x h), in chains
      // (trailChains). A chain is kept when one of its ends reaches the edge
      // of the image or of the data (within reach px), or when it is at least
      // minLength long: a trail that starts and ends inside the frame lasted
      // the whole exposure. Returns {kept, dropped}.
      var chains = trailChains( trails );
      var kept = [], dropped = 0;
      for ( var key in chains )
      {
         var idx = chains[key], ref = trails[idx[0]].geometry;
         for ( var m = 1; m < idx.length; ++m )
            if ( trails[idx[m]].geometry.half > ref.half ) ref = trails[idx[m]].geometry;
         var lo = Infinity, hi = -Infinity;
         for ( var m2 = 0; m2 < idx.length; ++m2 )
         {
            var g = trails[idx[m2]].geometry, at = ( g.x - ref.x ) * ref.ux + ( g.y - ref.y ) * ref.uy;
            var hh = g.half * Math.abs( g.ux * ref.ux + g.uy * ref.uy );
            lo = Math.min( lo, at - hh ); hi = Math.max( hi, at + hh );
         }
         var keep = hi - lo >= minLength ||
                    reachesEdge( img, w, h, ref.x + lo * ref.ux, ref.y + lo * ref.uy, -ref.ux, -ref.uy, reach ) ||
                    reachesEdge( img, w, h, ref.x + hi * ref.ux, ref.y + hi * ref.uy, ref.ux, ref.uy, reach );
         for ( var m3 = 0; m3 < idx.length; ++m3 )
            if ( keep ) kept.push( trails[idx[m3]] ); else ++dropped;
      }
      return { kept: kept, dropped: dropped };
   }

   function wholeTrail( t, img, w, h, reach, wholeLength )
   {
      // True for a whole geostationary trail: both ends inside the frame (not
      // within reach px of the edge of the image or of the data) and at least
      // wholeLength long (0 = no such test). Detection image (w x h).
      var g = t.geometry;
      if ( !( wholeLength > 0 ) || 2 * g.half < wholeLength )
         return false;
      return !reachesEdge( img, w, h, g.x - g.half * g.ux, g.y - g.half * g.uy, -g.ux, -g.uy, reach ) &&
             !reachesEdge( img, w, h, g.x + g.half * g.ux, g.y + g.half * g.uy, g.ux, g.uy, reach );
   }

   function bridgeGaps( trails, img, w, h, reach, wholeLength )
   {
      // Trails of one direction kept as satellite trails, all found on the
      // grid of the same theta (detection image). Along each chain of collinear
      // trails, every gap between two of them is masked by a straight bridge
      // from the end of the one to the start of the next, as wide as the wider
      // of the two. The bridge is drawn with the trail before it (versions of
      // StarlinkSweeperMaskCore.rasterize). A trail with both ends inside the
      // frame (not within reach px of its edge) and at least wholeLength long
      // is a whole object (a geostationary trail): it is never joined to
      // another (0 = no such test). Returns {gaps, length}: number of gaps
      // bridged and their total length, detection-image px.
      var median = function( v )
      {
         v.sort( function( x, y ) { return x - y; } );
         var n = v.length;
         return n == 0 ? 0 : ( n & 1 ) ? v[n >> 1] : 0.5 * ( v[( n >> 1 ) - 1] + v[n >> 1] );
      };
      var lineAt = function( t, u ) { return ( t.centre || 0 ) + ( t.slope || 0 ) * ( u - ( t.uCentre || 0 ) ); };
      var widthOf = function( t )
      {
         var los = [], his = [];
         for ( var p = 0; p < t.pieces.length; ++p )
         {
            var pc = t.pieces[p], ref = lineAt( t, 0.5 * ( pc.u0 + pc.u1 ) );
            los.push( pc.dLo - ref );
            his.push( pc.dHi - ref );
         }
         return { lo: median( los ), hi: median( his ) };
      };
      var whole = function( t ) { return wholeTrail( t, img, w, h, reach, wholeLength ); };
      var chains = trailChains( trails ), gaps = 0, length = 0;
      for ( var key in chains )
      {
         var members = [];
         for ( var i = 0; i < chains[key].length; ++i )
         {
            var tr = trails[chains[key][i]];
            if ( tr.pieces && tr.pieces.length > 0 ) members.push( tr );
         }
         members.sort( function( a, b ) { return a.uStart - b.uStart; } );
         var prev = null;
         for ( var m = 0; m < members.length; ++m )
         {
            var t = members[m];
            if ( prev && t.theta === prev.theta && t.uStart > prev.uEnd + 1 && !whole( prev ) && !whole( t ) )
            {
               var uA = prev.uEnd, uB = t.uStart, dA = lineAt( prev, uA ), dB = lineAt( t, uB );
               var wa = widthOf( prev ), wb = widthOf( t ), sl = ( dB - dA ) / ( uB - uA );
               var u0 = uA + 1, u1 = uB - 1, dMid = dA + sl * ( 0.5 * ( u0 + u1 ) - uA );
               var bridge = { theta: prev.theta, centre: dA, slope: sl, uCentre: uA, bridge: u1 - u0 + 1,
                              pieces: [ { u0: u0, u1: u1, dLo: dMid + Math.min( wa.lo, wb.lo ),
                                          dHi: dMid + Math.max( wa.hi, wb.hi ) } ] };
               prev.versions = ( prev.versions || [] ).concat( [ bridge ] );
               ++gaps;
               length += u1 - u0 + 1;
            }
            if ( !prev || t.uEnd > prev.uEnd ) prev = t;
         }
      }
      return { gaps: gaps, length: length };
   }

   function frameScale( img )
   {
      // Brightness scale of a detection image: 95th percentile minus median of
      // its pixels with data (a sample of about 200 000). The heights of the
      // cross check are divided by it, so that frames taken through a more or
      // less transparent sky compare. 0 when the image has too few data.
      var n = img.length, step = Math.max( 1, Math.floor( n / 200000 ) ), v = new Float32Array( Math.ceil( n / step ) ), m = 0;
      for ( var i = 0; i < n; i += step )
         if ( img[i] != 0 && img[i] == img[i] ) v[m++] = img[i];
      if ( m < 1000 )
         return 0;
      v = v.subarray( 0, m );
      v.sort();
      return v[Math.floor( 0.95 * ( m - 1 ) )] - v[Math.floor( 0.5 * ( m - 1 ) )];
   }

   function lineProbe( trails, idx )
   {
      // The line of a chain of trails (trailChains): its segments, one per
      // piece found on the frame (bridges excluded), each on the fitted line of
      // its trail, and its half width (detection-image px).
      var segments = [], widths = [];
      for ( var i = 0; i < idx.length; ++i )
      {
         var t = trails[idx[i]], dc = t.centre || 0, sl = t.slope || 0, uc = t.uCentre || 0;
         for ( var p = 0; p < ( t.pieces ? t.pieces.length : 0 ); ++p )
         {
            // each piece on the middle of its own extent across the line
            var pc = t.pieces[p], um = 0.5 * ( pc.u0 + pc.u1 );
            segments.push( { theta: t.theta, centre: 0.5 * ( pc.dLo + pc.dHi ) + sl * ( uc - um ), slope: sl, uCentre: uc,
                             u0: pc.u0, u1: pc.u1 } );
            widths.push( pc.dHi - pc.dLo );
         }
      }
      widths.sort( function( a, b ) { return a - b; } );
      var hw = widths.length ? Math.max( 1, Math.ceil( 0.5 * widths[widths.length >> 1] ) ) : 1;
      return { segments: segments, hw: hw };
   }

   function lineHeightLocal( img, w, h, line )
   {
      // Height of a line (lineProbe) against its local background: the whole
      // line as one section of lineSections (each position along the line
      // against the median of the pixels 6 to 16 px beyond its half width on
      // both sides), so that a bright area along the way neither hides a trail
      // nor makes one. Returns {height, err} or null without enough data.
      var cx = w / 2 - 0.5, cy = h / 2 - 0.5, far0 = line.hw + 6, far1 = line.hw + 16, nFar = 2 * ( far1 - far0 + 1 ), nu = 0;
      for ( var i = 0; i < line.segments.length; ++i )
         nu += line.segments[i].u1 - line.segments[i].u0 + 1;
      var at = function( xi, yi )
      {
         if ( !( xi >= 0 && yi >= 0 && xi <= w - 1 && yi <= h - 1 ) )
            return NaN;
         var x0 = Math.floor( xi ), y0 = Math.floor( yi );
         var x1 = x0 < w - 1 ? x0 + 1 : x0, y1 = y0 < h - 1 ? y0 + 1 : y0, fx = xi - x0, fy = yi - y0;
         var p = img[y0 * w + x0], q = img[y0 * w + x1], r = img[y1 * w + x0], z = img[y1 * w + x1];
         if ( p == 0 || q == 0 || r == 0 || z == 0 )
            return NaN;
         return ( 1 - fy ) * ( ( 1 - fx ) * p + fx * q ) + fy * ( ( 1 - fx ) * r + fx * z );
      };
      var median = function( v, n )
      {
         if ( n == 0 ) return NaN;
         var a = v.subarray( 0, n );
         a.sort();
         return ( n & 1 ) ? a[n >> 1] : 0.5 * ( a[( n >> 1 ) - 1] + a[n >> 1] );
      };
      var fv = new Float32Array( nFar ), res = new Float32Array( nu * nFar ), cen = [], n = 0, nr = 0;
      for ( var o = 0; o < 5; ++o ) cen.push( new Float32Array( nu ) );
      for ( var g = 0; g < line.segments.length; ++g )
      {
         var sg = line.segments[g], a = sg.theta * Math.PI / 180, c = Math.cos( a ), s = Math.sin( a );
         for ( var u = sg.u0; u <= sg.u1; ++u )
         {
            var d0 = sg.centre + sg.slope * ( u - sg.uCentre ), nf = 0;
            for ( var sd = -1; sd <= 1; sd += 2 )
               for ( var of = far0; of <= far1; ++of )
               {
                  var dd = d0 + sd * of, v = at( dd * c - u * s + cx, dd * s + u * c + cy );
                  if ( v == v ) fv[nf++] = v;
               }
            if ( nf < nFar / 2 )
               continue;
            var bgu = median( Float32Array.from( fv.subarray( 0, nf ) ), nf ), ok = true, cv = [];
            for ( var oc = -2; oc <= 2 && ok; ++oc )
            {
               var dc = d0 + oc, vc = at( dc * c - u * s + cx, dc * s + u * c + cy );
               if ( vc == vc ) cv.push( vc - bgu ); else ok = false;
            }
            if ( !ok )
               continue;
            for ( var oc2 = 0; oc2 < 5; ++oc2 ) cen[oc2][n] = cv[oc2];
            for ( var j = 0; j < nf; ++j ) res[nr++] = Math.abs( fv[j] - bgu );
            ++n;
         }
      }
      if ( n < 32 )
         return null;
      var peak = -Infinity;
      for ( var oc3 = 0; oc3 < 5; ++oc3 )
      {
         var m = median( cen[oc3], n );
         if ( m > peak ) peak = m;
      }
      return { height: peak, err: 1.2533 * 1.4826 * median( res, nr ) / Math.sqrt( n ) };
   }

   function lineSections( img, w, h, line, len, where )
   {
      // How a line (lineProbe) stands out on its own frame, section by section:
      // each segment is cut into sections of len detection-image px; in each
      // section, at every position along the line, the background is the
      // median of the pixels 6 to 16 px beyond the half width on both sides
      // (so that a bright area along the way does not count as noise). The height
      // of a section is the peak, within 2 px of the line, of the median along
      // the section of the pixel minus its local background; its error comes
      // from the spread of the background pixels around their local
      // background. Returns the height/error ratio of every section with
      // enough data; where (optional array) receives the extent of each of
      // them along the line ({u0, u1}).
      var cx = w / 2 - 0.5, cy = h / 2 - 0.5, far0 = line.hw + 6, far1 = line.hw + 16, nFar = 2 * ( far1 - far0 + 1 );
      var at = function( xi, yi )
      {
         if ( !( xi >= 0 && yi >= 0 && xi <= w - 1 && yi <= h - 1 ) )
            return NaN;
         var x0 = Math.floor( xi ), y0 = Math.floor( yi );
         var x1 = x0 < w - 1 ? x0 + 1 : x0, y1 = y0 < h - 1 ? y0 + 1 : y0, fx = xi - x0, fy = yi - y0;
         var p = img[y0 * w + x0], q = img[y0 * w + x1], r = img[y1 * w + x0], z = img[y1 * w + x1];
         if ( p == 0 || q == 0 || r == 0 || z == 0 )
            return NaN;
         return ( 1 - fy ) * ( ( 1 - fx ) * p + fx * q ) + fy * ( ( 1 - fx ) * r + fx * z );
      };
      var median = function( v, n )
      {
         if ( n == 0 ) return NaN;
         var a = v.subarray( 0, n );
         a.sort();
         return ( n & 1 ) ? a[n >> 1] : 0.5 * ( a[( n >> 1 ) - 1] + a[n >> 1] );
      };
      var out = [], fv = new Float32Array( nFar ), res = new Float32Array( len * nFar ), cen = [];
      for ( var o = 0; o < 5; ++o ) cen.push( new Float32Array( len ) );
      for ( var g = 0; g < line.segments.length; ++g )
      {
         var sg = line.segments[g], a = sg.theta * Math.PI / 180, c = Math.cos( a ), s = Math.sin( a );
         var nSec = Math.max( 1, Math.round( ( sg.u1 - sg.u0 + 1 ) / len ) ), step = ( sg.u1 - sg.u0 + 1 ) / nSec;
         for ( var k = 0; k < nSec; ++k )
         {
            var ua = Math.round( sg.u0 + k * step ), ub = Math.round( sg.u0 + ( k + 1 ) * step ) - 1, nu = 0, nr = 0;
            for ( var u = ua; u <= ub && nu < len; ++u )
            {
               var d0 = sg.centre + sg.slope * ( u - sg.uCentre ), nf = 0;
               for ( var sd = -1; sd <= 1; sd += 2 )
                  for ( var of = far0; of <= far1; ++of )
                  {
                     var dd = d0 + sd * of, v = at( dd * c - u * s + cx, dd * s + u * c + cy );
                     if ( v == v ) fv[nf++] = v;
                  }
               if ( nf < nFar / 2 )
                  continue;
               var row = Float32Array.from( fv.subarray( 0, nf ) ), bgu = median( row, nf ), ok = true, cv = [];
               for ( var oc = -2; oc <= 2 && ok; ++oc )
               {
                  var dc = d0 + oc, vc = at( dc * c - u * s + cx, dc * s + u * c + cy );
                  if ( vc == vc ) cv.push( vc - bgu ); else ok = false;
               }
               if ( !ok )
                  continue;
               for ( var oc2 = 0; oc2 < 5; ++oc2 ) cen[oc2][nu] = cv[oc2];
               for ( var j = 0; j < nf; ++j ) res[nr++] = Math.abs( fv[j] - bgu );
               ++nu;
            }
            if ( nu < 32 )
               continue;
            var peak = -Infinity;
            for ( var oc3 = 0; oc3 < 5; ++oc3 )
            {
               var m = median( cen[oc3], nu );
               if ( m > peak ) peak = m;
            }
            var err = 1.2533 * 1.4826 * median( res, nr ) / Math.sqrt( nu );
            if ( err > 0 )
            {
               out.push( peak / err );
               if ( where ) where.push( { u0: ua, u1: ub } );
            }
         }
      }
      return out;
   }

   function thinTrail( pk, opt )
   {
      // A line shows as a thin trail on its own frame when at least
      // crossSections of its sections (all of them on a shorter line) stand at
      // crossK errors or more above their local background; without any
      // section measured, the whole-line profile decides.
      var sc = pk.sections || [];
      if ( sc.length == 0 )
         return pk.height >= opt.crossK * pk.err;
      var n = 0;
      for ( var i = 0; i < sc.length; ++i )
         if ( sc[i] >= opt.crossK ) ++n;
      return n >= Math.min( opt.crossSections, sc.length );
   }

   function evenTrail( pk, opt, strict )
   {
      // A line found by the search along the belt must show over most of its
      // length: the section at the lower (1 - geoShare) quantile stands at
      // crossK errors or more. A line laid at a slight angle across a trail,
      // or running on from its end, shows on a part of its length only. Asked
      // last, of the lines absent from the other frames, so that the log can
      // tell these few unsure lines from the many that are part of the sky.
      // A line standing at crossK errors or more at both its ends is not one
      // of those (they show at one end, or in the middle): a faint trail that
      // fades on a stretch of its length (a brighter area of the sky, a star).
      // strict: without that exception.
      var sc = ( pk.sections || [] ).slice();
      if ( sc.length == 0 )
         return true;                                   // the whole-line profile decides
      if ( !strict && sc.length >= 2 && sc[0] >= opt.crossK && sc[sc.length - 1] >= opt.crossK )
         return true;
      sc.sort( function( a, b ) { return a - b; } );
      return sc[Math.floor( ( 1 - opt.geoShare ) * ( sc.length - 1 ) )] >= opt.crossK;
   }

   function geoOptions( opt )
   {
      // Options of the search along the belt for the mask core: geoMaxAngle and
      // geoAngleStep, then whatever the caller set in geoDetect.
      var o = { maxAngle: opt.geoMaxAngle, angleStep: opt.geoAngleStep };
      if ( opt.geoDetect ) for ( var k in opt.geoDetect ) o[k] = opt.geoDetect[k];
      return o;
   }

   function geoLevels( opt )
   {
      // Core thresholds of the search of every frame along the belt, highest
      // first: the threshold of the detector (or the one set by the caller in
      // geoDetect, then alone), and geoCoreK when it is lower.
      var first = StarlinkSweeperMaskCore.DEFAULTS.coreK;
      if ( opt.geoDetect && opt.geoDetect.coreK !== undefined )
         return [ opt.geoDetect.coreK ];
      return opt.geoCoreK > 0 && opt.geoCoreK < first ? [ first, opt.geoCoreK ] : [ first ];
   }

   function probeFrame( d )
   {
      // Body of a cross-check thread: the heights of the lines d.lines
      // (lineProbe) on the frame d.path, and its brightness scale.
      var t0 = Date.now(), fr = readFrame( d.path ), det = StarlinkSweeperMaskCore.binMean2( fr.data, fr.width, fr.height );
      fr.data = null;
      var heights = [];
      for ( var i = 0; i < d.lines.length; ++i )
         heights.push( lineHeightLocal( det.data, det.w, det.h, d.lines[i] ) );
      return { width: fr.width, height: fr.height, scale: frameScale( det.data ), heights: heights,
               seconds: ( Date.now() - t0 ) / 1000 };
   }

   function extendTrail( t, img, w, h, seg, maxGap, k )
   {
      // Follows a trail of the detection image (w x h) past each of its ends,
      // segment by segment (seg samples), while its profile across the line
      // still looks like this trail: a peak on the fitted line, at least k
      // errors above the background, with both sides down at the background
      // (thin, of the same width), not a broad structure. Up to maxGap failed
      // segments in a row are bridged when the trail shows again beyond them.
      // The pieces found are added to t (grid of t.theta). Returns the number
      // of detection-image px added along the trail.
      if ( !t.pieces || t.pieces.length == 0 )
         return 0;
      var a = t.theta * Math.PI / 180, c = Math.cos( a ), s = Math.sin( a );
      var cx = w / 2 - 0.5, cy = h / 2 - 0.5, sl = t.slope || 0, dc = t.centre || 0, uc = t.uCentre || 0;
      var line = function( u ) { return dc + sl * ( u - uc ); };
      var at = function( d, u )
      {
         // bilinear sample at grid coordinates (d across, u along); NaN outside
         // the image or next to a pixel without data
         var xi = d * c - u * s + cx, yi = d * s + u * c + cy;
         if ( !( xi >= 0 && yi >= 0 && xi <= w - 1 && yi <= h - 1 ) )
            return NaN;
         var x0 = Math.floor( xi ), y0 = Math.floor( yi );
         var x1 = x0 < w - 1 ? x0 + 1 : x0, y1 = y0 < h - 1 ? y0 + 1 : y0, fx = xi - x0, fy = yi - y0;
         var p = img[y0 * w + x0], q = img[y0 * w + x1], r = img[y1 * w + x0], z = img[y1 * w + x1];
         if ( p == 0 || q == 0 || r == 0 || z == 0 )
            return NaN;
         return ( 1 - fy ) * ( ( 1 - fx ) * p + fx * q ) + fy * ( ( 1 - fx ) * r + fx * z );
      };
      var median = function( v )
      {
         v.sort( function( x, y ) { return x - y; } );
         var n = v.length;
         return n == 0 ? NaN : ( n & 1 ) ? v[n >> 1] : 0.5 * ( v[( n >> 1 ) - 1] + v[n >> 1] );
      };
      // width of the pieces around the fitted line (median of the pieces)
      var los = [], his = [];
      for ( var p0 = 0; p0 < t.pieces.length; ++p0 )
      {
         var pc = t.pieces[p0], ref = line( 0.5 * ( pc.u0 + pc.u1 ) );
         los.push( pc.dLo - ref );
         his.push( pc.dHi - ref );
      }
      var lo = median( los ), hi = median( his ), hw = Math.max( 1, Math.ceil( 0.5 * ( hi - lo ) ) );
      var near0 = hw + 2, near1 = hw + 4, far0 = hw + 6, far1 = hw + 10;
      var looksLikeTrail = function( u0, u1 )
      {
         // profile of the segment [u0, u1]: median along u at each offset
         var P = {}, farSamples = [], nCentre = 0;
         for ( var o = -far1; o <= far1; ++o )
         {
            var v = [];
            for ( var u = u0; u <= u1; ++u )
            {
               var x = at( line( u ) + o, u );
               if ( x == x ) v.push( x );
            }
            if ( o == 0 ) nCentre = v.length;
            if ( Math.abs( o ) >= far0 )
               for ( var i = 0; i < v.length; ++i ) farSamples.push( v[i] );
            P[o] = v.length >= ( seg >> 1 ) ? median( v ) : NaN;
         }
         if ( nCentre < ( seg >> 1 ) )
            return null;                        // edge of the image or of the data: stop
         var far = [];
         for ( var o2 = far0; o2 <= far1; ++o2 )
         {
            if ( P[o2] == P[o2] ) far.push( P[o2] );
            if ( P[-o2] == P[-o2] ) far.push( P[-o2] );
         }
         if ( far.length < 4 || farSamples.length < 16 )
            return false;
         var bg = median( far ), m = median( farSamples.slice() ), dev = [];
         for ( var j = 0; j < farSamples.length; ++j ) dev.push( Math.abs( farSamples[j] - m ) );
         var err = 1.2533 * 1.4826 * median( dev ) / Math.sqrt( nCentre );
         var peak = -Infinity;
         for ( var o3 = -2; o3 <= 2; ++o3 )
            if ( P[o3] > peak ) peak = P[o3];
         var amp = peak - bg;
         if ( !( amp >= k * err ) )
            return false;
         for ( var side = -1; side <= 1; side += 2 )
         {
            var sum = 0, n = 0;
            for ( var o4 = near0; o4 <= near1; ++o4 )
               if ( P[side * o4] == P[side * o4] ) { sum += P[side * o4]; ++n; }
            if ( n == 0 || sum / n - bg > 0.5 * amp )
               return false;                    // broad structure, not a thin trail
         }
         return true;
      };
      var added = 0;
      for ( var dir = -1; dir <= 1; dir += 2 )
      {
         var end = dir > 0 ? t.pieces[t.pieces.length - 1].u1 : t.pieces[0].u0, good = 0, gap = 0, edgeEnd = null;
         for ( var kk = 0; ; ++kk )
         {
            var ua = end + dir * ( 1 + kk * seg ), ub = end + dir * ( ( kk + 1 ) * seg );
            var ok = looksLikeTrail( Math.min( ua, ub ), Math.max( ua, ub ) );
            if ( ok === null )
            {
               // edge of the data: a trail followed up to here goes on to the edge
               if ( good > 0 && gap == 0 )
               {
                  var ul = end + dir * good * seg;
                  while ( at( line( ul + dir ), ul + dir ) == at( line( ul + dir ), ul + dir ) ) ul += dir;
                  edgeEnd = ul;
               }
               break;
            }
            if ( ok ) { good = kk + 1; gap = 0; }
            else if ( ++gap > maxGap ) break;
         }
         if ( good == 0 )
            continue;
         var ue = edgeEnd !== null ? edgeEnd : end + dir * good * seg, um = 0.5 * ( end + dir + ue );
         var piece = { u0: Math.min( end + dir, ue ), u1: Math.max( end + dir, ue ), dLo: line( um ) + lo, dHi: line( um ) + hi };
         if ( dir > 0 ) { t.pieces.push( piece ); t.uEnd = piece.u1; }
         else { t.pieces.unshift( piece ); t.uStart = piece.u0; }
         added += Math.abs( ue - end );
      }
      if ( added > 0 )
      {
         // geometry of the longer trail (as StarlinkSweeperMaskCore's trailGeometry)
         var uMid = 0.5 * ( t.uStart + t.uEnd ), dMid = line( uMid ), dx = sl * c - s, dy = sl * s + c;
         var nn = Math.sqrt( dx * dx + dy * dy );
         t.geometry = { x: dMid * c - uMid * s, y: dMid * s + uMid * c, ux: dx / nn, uy: dy / nn,
                        half: 0.5 * ( t.uEnd - t.uStart ) * nn, angle: t.geometry.angle };
         t.length = t.uEnd - t.uStart + 1;
      }
      return added;
   }

   function detectFrame( full, W, H, d, S, MC, optics )
   {
      // Trails of one frame (full: channelMean, W x H). d: {minScore,
      // groupAngle, keepDistance, detect, binning, minSpeed, edgeReach, extend,
      // extendK, extendGap, bridge, geoSpeed, sky}. d.sky: fixed sky of the
      // group at the scale of the scan ({data, known, w, h}, groupSky) or
      // null. S: the
      // scan core (binMeanNoData, analyseBinned, FINE_BIN); MC: the mask core;
      // optics: frameOptics() of the frame or null (no length check). Returns a
      // result for MC.rasterize ({w, h, theta, trails}) with the scan summary.
      var b8 = S.binMeanNoData( full, W, H, S.FINE_BIN );
      var sky = d.sky && d.sky.w == b8.w && d.sky.h == b8.h ? d.sky : undefined;
      var scan = S.analyseBinned( b8.data, b8.w, b8.h, b8.invalid, 100, d.minLine, sky );
      var lines = scan.lines, score = scan.score;
      if ( scan.sky )
      {
         // the frame as it is is scanned too, and the lines of both scans are
         // followed: with the fixed sky removed, a short trail riding on a broad
         // structure of the sky (that lifted its whole line) can drop out of the
         // candidates, and the masking never misses a line the scan of the frame
         // as it is gives
         var plainScan = S.analyseBinned( b8.data, b8.w, b8.h, b8.invalid, 100, d.minLine );
         lines = lines.concat( plainScan.lines );
         if ( plainScan.score > score ) score = plainScan.score;
      }
      var cand = [];
      for ( var i = 0; i < lines.length; ++i )
         if ( lines[i].score >= d.minScore )
            cand.push( lines[i] );
      cand.sort( function( a, b ) { return b.score - a.score; } );
      var groups = [];
      for ( var k = 0; k < cand.length; ++k )
      {
         var found = false;
         for ( var g = 0; g < groups.length && !found; ++g )
         {
            var da = Math.abs( ( ( cand[k].angle - groups[g].angle ) % 180 + 270 ) % 180 - 90 );
            if ( da < d.groupAngle ) { groups[g].lines.push( cand[k] ); found = true; }
         }
         if ( !found ) groups.push( { angle: cand[k].angle, lines: [ cand[k] ] } );
      }
      var det = MC.binMean2( full, W, H ), trails = [], far = 0, rejected = 0, short = 0, extended = 0;
      var bridged = 0, bridgedLength = 0;
      var seg = ( d.detect && d.detect.segment ) || MC.DEFAULTS.segment;
      var ratio = S.FINE_BIN / d.binning;      // scan bins -> detection-image px
      // shortest trail ending inside the frame, detection-image px
      var minLength = optics && d.minSpeed > 0 ? d.minSpeed * optics.exposure / optics.scale / d.binning : 0;
      // length of a whole geostationary trail ending inside the frame, detection-image px (85% of its motion)
      var wholeLength = optics && d.geoSpeed > 0 ? 0.85 * d.geoSpeed * optics.exposure / optics.scale / d.binning : 0;
      for ( var q = 0; q < groups.length; ++q )
      {
         var th = groups[q].angle, r = MC.detect( det.data, det.w, det.h, th, d.detect );
         var c = Math.cos( th * Math.PI / 180 ), s = Math.sin( th * Math.PI / 180 ), kept = [];
         rejected += r.rejected.length;
         for ( var t = 0; t < r.trails.length; ++t )
         {
            var gm = r.trails[t].geometry, best = 1e9, star = false;
            for ( var l = 0; l < groups[q].lines.length; ++l )
            {
               var gap = Math.abs( gm.x * c + gm.y * s - ratio * groups[q].lines[l].rho );
               if ( gap < best ) { best = gap; star = !!groups[q].lines[l].star; }
            }
            if ( best <= d.keepDistance )
            {
               // the nearest line of the scan lies on a saturated star (fixed sky removed): to be compared
               if ( star ) r.trails[t].star = true;
               kept.push( r.trails[t] );
            }
            else
               ++far;
         }
         // follow each trail first, so that the length is judged on the whole trail
         var grown = [];
         if ( d.extend )
            for ( var e = 0; e < kept.length; ++e )
               if ( extendTrail( kept[e], det.data, det.w, det.h, seg, d.extendGap, d.extendK ) > 0 )
                  grown.push( kept[e] );
         if ( minLength > 0 && kept.length > 0 )
         {
            var lr = lengthRule( kept, det.data, det.w, det.h, minLength, d.edgeReach / d.binning );
            kept = lr.kept;
            short += lr.dropped;
         }
         for ( var e2 = 0; e2 < grown.length; ++e2 )
            if ( kept.indexOf( grown[e2] ) >= 0 ) ++extended;
         // a trail kept as a satellite trail is masked without gaps
         if ( d.bridge && kept.length > 1 )
         {
            var bg = bridgeGaps( kept, det.data, det.w, det.h, d.edgeReach / d.binning, wholeLength );
            bridged += bg.gaps;
            bridgedLength += bg.length * d.binning;
         }
         trails = trails.concat( kept );
      }
      // the lines kept, measured on this frame for the cross check with the other frames of the group
      var probes = [], scale = 0, onStar = 0;
      if ( !d.crossCheck && scan.sky )
      {
         // never compared: the lines on a saturated star are not masked (not expected, the fixed sky needs the check)
         var plain = [];
         for ( var ts = 0; ts < trails.length; ++ts )
            if ( !trails[ts].star ) plain.push( trails[ts] );
         trails = plain;
      }
      if ( d.crossCheck && trails.length > 0 )
      {
         scale = frameScale( det.data );
         var chains = trailChains( trails );
         for ( var key in chains )
         {
            var pr = lineProbe( trails, chains[key] ), hl = lineHeightLocal( det.data, det.w, det.h, pr );
            pr.trails = chains[key];
            pr.geo = false;                     // a whole geostationary trail: never compared
            pr.star = false;                    // on a saturated star, fixed sky removed: masked only if compared
            for ( var gi = 0; gi < chains[key].length; ++gi )
            {
               if ( wholeTrail( trails[chains[key][gi]], det.data, det.w, det.h, d.edgeReach / d.binning, wholeLength ) )
                  pr.geo = true;
               if ( trails[chains[key][gi]].star )
                  pr.star = true;
            }
            if ( pr.star ) ++onStar;
            pr.height = hl ? hl.height : NaN;
            pr.err = hl ? hl.err : NaN;
            pr.sections = lineSections( det.data, det.w, det.h, pr, d.crossSection );
            probes.push( pr );
         }
      }
      return { w: det.w, h: det.h, theta: 0, trails: trails, score: score, candidates: cand.length,
               directions: groups.length, far: far, rejected: rejected, short: short, lengthChecked: minLength > 0,
               extended: extended, bridged: bridged, bridgedLength: bridgedLength, probes: probes, scale: scale,
               sky: !!scan.sky, skyAsked: !!sky, onStar: onStar };
   }

   function frameDetection( d )
   {
      // Body of a detection thread: d = {path, minScore, groupAngle,
      // keepDistance, detect, binning, ...} (detectData).
      var t0 = Date.now(), fr = readFrame( d.path );
      var S = { FINE_BIN: FINE_BIN, binMeanNoData: binMeanNoData, analyseBinned: analyseBinned };
      var res = detectFrame( fr.data, fr.width, fr.height, d, S, StarlinkSweeperMaskCore, fr.optics );
      res.belt = fr.belt;
      if ( res.sky && fr.belt != "out" )
      {
         // the direction of the belt (frames in it or without position) is taken from the trails of the
         // frame as it is (no fixed sky removed), as without the fixed sky: the trails found with it
         // give more angles, and a direction moved by a few thousandths of a degree loses faint
         // trails of the search
         var plain = {};
         for ( var key in d ) plain[key] = d[key];
         plain.sky = null;
         plain.crossCheck = false;
         var pr = detectFrame( fr.data, fr.width, fr.height, plain, S, StarlinkSweeperMaskCore, fr.optics );
         res.plainAngles = [];
         for ( var pt = 0; pt < pr.trails.length; ++pt ) res.plainAngles.push( pr.trails[pt].geometry.angle );
      }
      res.rotation = fr.rotation;
      return { result: res, width: fr.width, height: fr.height, seconds: ( Date.now() - t0 ) / 1000 };
   }

   function scanFrame( d )
   {
      // Body of a thread: frame d.path at the scale of the scan, for the fixed
      // sky of its group (groupSky).
      var fr = readFrame( d.path ), b8 = binMeanNoData( fr.data, fr.width, fr.height, FINE_BIN );
      return { data: b8.data, invalid: b8.invalid, w: b8.w, h: b8.h };
   }

   function threadSource( body )
   {
      // Source of a thread: the scan core, the mask core, the helpers above,
      // and body (frameDetection or probeFrame) as the value of the script.
      var src = [ StarlinkSweeperScan.coreSource(),
                  "var StarlinkSweeperMaskCore = ( " + StarlinkSweeperMaskCoreFactory.toString() + " )();" ];
      var helpers = [ channelMean, frameOptics, frameRotation, beltZone, readFrame, trailChains, reachesEdge, lengthRule, wholeTrail,
                      bridgeGaps, frameScale,
                      lineProbe, lineHeightLocal, lineSections, thinTrail, evenTrail, extendTrail, furthestVersions, alreadyFound, detectFrame ];
      for ( var i = 0; i < helpers.length; ++i )
         src.push( helpers[i].toString() );
      src.push( "( " + body.toString() + " )" );
      return src.join( "\n" );
   }

   function detectData( opt )
   {
      return { minScore: opt.minScore, minLine: opt.minLine, groupAngle: opt.groupAngle, keepDistance: opt.keepDistance,
               detect: opt.detect, binning: opt.binning, minSpeed: opt.minSpeed, edgeReach: opt.edgeReach,
               extend: opt.extend, extendK: opt.extendK, extendGap: opt.extendGap, bridge: opt.bridge,
               geoSpeed: opt.geoSpeed, crossCheck: opt.crossCheck, crossSection: opt.crossSection, sky: opt.sky || null };
   }

   function threadCount( opt, paths )
   {
      // 1 (serial) without Thread objects (PixInsight before 1.9.5) or for a
      // single frame; otherwise opt.threads or the setting, and when it is 0
      // (automatic) as many as the processors and the available memory permit
      // (a frame read in full, its detection images and buffers per thread).
      // Not limited to the number of frames: the search along the belt runs
      // one task per frame and direction, and each queue starts no more
      // threads than it has tasks.
      if ( typeof Thread === "undefined" || paths.length < 2 )
         return 1;
      var n = opt.threads;
      if ( n === null || n === undefined )
      {
         n = Settings.read( "StarlinkSweeper/threads", DataType.Int32 );
         if ( !Settings.lastReadOK ) n = 0;
      }
      if ( !( n >= 1 ) )
      {
         n = Thread.numberOfProcessors;
         try
         {
            var mem = System.physicalMemoryStatus(), per = 0;
            var f = new FileFormatInstance( new FileFormat( File.extractExtension( paths[0] ), true, false ) );
            var desc = f.open( paths[0], "" );
            f.close();
            if ( desc && desc.length > 0 )
               per = 4 * desc[0].width * desc[0].height * ( desc[0].numberOfChannels + 2 ) + 268435456;
            if ( mem && mem.availableBytes > 0 && per > 0 )
               n = Math.min( n, Math.floor( 0.6 * mem.availableBytes / per ) );
         }
         catch ( e ) {}
      }
      return Math.max( 1, Math.round( n ) );
   }

   function threadFailed( opt, path, what, e )
   {
      // A thread that throws is run again in the main thread, on one core:
      // said in the log, so that a slow run can be told from a failing one.
      opt.log( "** " + baseName( path ) + ": " + what + " thread failed (" + e.message +
               "), run again in the main thread" );
   }

   function detectionPool( paths, data, n, idle, body, each )
   {
      // Runs body (frameDetection by default) on paths[i] on up to n threads
      // at a time, in the order of i; each[i], when given, adds its own keys
      // to the data of task i. result( i ) waits for frame i (calling
      // idle() meanwhile) and returns its result, false when idle() returns
      // true (stop requested), or throws its error. stop() aborts and joins
      // the running threads: it must be called in every case.
      var src = threadSource( body || frameDetection ), next = 0, running = [], done = {};
      function refill()
      {
         for ( var k = running.length - 1; k >= 0; --k )
            if ( !running[k].thread.isActive )
            {
               var e = running[k];
               e.thread.wait();
               done[e.index] = e.thread.error ? { error: e.thread.error } : { value: e.thread.result };
               running.splice( k, 1 );
            }
         while ( running.length < n && next < paths.length )
         {
            var d = {};
            for ( var key in data ) d[key] = data[key];
            d.path = paths[next];
            if ( each ) for ( var key2 in each[next] ) d[key2] = each[next][key2];
            var t = new Thread( src, d );
            t.start();
            running.push( { thread: t, index: next++ } );
         }
      }
      refill();
      return {
         result: function( i )
         {
            for ( ;; )
            {
               refill();
               if ( done[i] )
               {
                  var r = done[i];
                  delete done[i];
                  if ( r.error )
                     throw new Error( r.error );
                  return r.value;
               }
               var waiting = null;
               for ( var k = 0; k < running.length && !waiting; ++k )
                  if ( running[k].index == i ) waiting = running[k].thread;
               if ( !waiting )
                  throw new Error( "frame " + i + " was not scheduled for detection" );
               if ( !waiting.wait( 100 ) && idle && idle() )
                  return false;
            }
         },
         stop: function()
         {
            next = paths.length;
            for ( var k = 0; k < running.length; ++k ) running[k].thread.abort();
            for ( var k2 = 0; k2 < running.length; ++k2 ) running[k2].thread.wait();
            running = [];
         }
      };
   }

   // ------------------------------------------------------------- frames

   function applyMask( win, mask, value )
   {
      // Writes value under the mask in every channel.
      var view = win.mainView, img = view.image, rect = new Rect( 0, 0, img.width, img.height );
      view.beginProcess( NO_SWAP_FILE );
      try
      {
         var d = new Float32Array( img.width * img.height );
         for ( var c = 0; c < img.numberOfChannels; ++c )
         {
            img.getSamples( d, rect, c );
            for ( var i = 0; i < d.length; ++i )
               if ( mask[i] ) d[i] = value;
            img.setSamples( d, rect, c );
         }
      }
      finally
      {
         view.endProcess();
      }
   }

   function addHistory( win, text )
   {
      var kw = win.keywords;
      kw.push( new FITSKeyword( "HISTORY", "", text ) );
      win.keywords = kw;
   }

   function writeImage( path, data, w, h, bits, real, hints )
   {
      // Writes a one-channel image ([0,1] data) as XISF with the given sample
      // format (without setOptions() it would be 16-bit integer).
      var win = new ImageWindow( w, h, 1, bits, real, false /*color*/, "StarlinkSweeper_tmp" );
      try
      {
         var view = win.mainView;
         view.beginProcess( NO_SWAP_FILE );
         view.image.setSamples( data, new Rect( 0, 0, w, h ), 0 );
         view.endProcess();
         var f = new FileFormatInstance( new FileFormat( ".xisf", false /*read*/, true /*write*/ ) );
         if ( !f.create( path, hints || "" ) )
            throw new Error( "Unable to create " + path );
         var d = new ImageDescription;
         d.bitsPerSample = bits;
         d.ieeefpSampleFormat = real;
         if ( !f.setOptions( d ) )
            throw new Error( "Unable to set the sample format of " + path );
         if ( !f.writeImage( view.image ) )
            throw new Error( "Unable to write " + path );
         f.close();
      }
      finally
      {
         win.forceClose();
      }
   }

   function processFrame( path, opt, coverage, found )
   {
      // Detects and masks the trails of one frame. found: the detection made
      // by a thread (frameDetection), or none. coverage: {count, before, w, h,
      // frames}, updated with the valid pixels left.
      var t0 = Date.now();
      var ws = ImageWindow.open( path, "", "", true );
      if ( ws.length < 1 )
         throw new Error( "Unable to open " + path );
      for ( var k = 1; k < ws.length; ++k ) ws[k].forceClose();
      var win = ws[0];
      try
      {
         var img = win.mainView.image, W = img.width, H = img.height, res;
         var full = null;
         if ( found )
         {
            if ( found.width != W || found.height != H )
               throw new Error( "the detection thread read an image of another size" );
            res = found.result;
         }
         else
         {
            full = channelMean( img );
            StarlinkSweeperScan.setAbort( opt.abort );
            try
            {
               res = detectFrame( full, W, H, detectData( opt ), StarlinkSweeperScan, StarlinkSweeperMaskCore,
                                  frameOptics( win.keywords ) );
            }
            finally
            {
               StarlinkSweeperScan.setAbort( null );
            }
         }
         var mask = new Uint8Array( W * H );
         var pixels = res.trails.length ? StarlinkSweeperMaskCore.rasterize( res, W, H, opt.binning, opt.margin, opt.endMargin, mask ) : 0;
         var maskBytes = 0, output = "";
         if ( pixels > 0 )
         {
            if ( !opt.dryRun )
            {
               applyMask( win, mask, opt.noData );
               addHistory( win, "StarlinkSweeper " + VERSION + ": " + res.trails.length + " trails, " +
                           pixels + " pixels set to " + opt.noData );
               output = opt.copyDir + "/" + baseName( path ) + File.extractExtension( path );
               if ( !win.saveAs( output, false /*query*/, false /*messages*/, false /*strict*/, false /*verifyOverwrite*/ ) )
                  throw new Error( "Unable to write " + output );
            }
            if ( opt.outputDir && opt.writeMasks )
            {
               var m = new Float32Array( W * H ), mp = opt.outputDir + "/" + baseName( path ) + "_mask.xisf";
               for ( var i = 0; i < m.length; ++i ) m[i] = mask[i];
               writeImage( mp, m, W, H, 8, false, MASK_HINTS );
               try { maskBytes = new FileInfo( mp ).size; } catch ( e ) {}
            }
         }
         if ( coverage )
         {
            if ( !full ) full = channelMean( img );   // after masking: the masked pixels read 0
            if ( !coverage.count )
            {
               coverage.w = W; coverage.h = H;
               coverage.count = new Uint16Array( W * H );    // valid frames after masking
               coverage.before = new Uint16Array( W * H );   // valid frames before masking
            }
            if ( coverage.w == W && coverage.h == H )
            {
               for ( var j = 0; j < full.length; ++j )
               {
                  if ( full[j] != 0 || mask[j] ) ++coverage.before[j];
                  if ( full[j] != 0 && !mask[j] ) ++coverage.count[j];
               }
               ++coverage.frames;
            }
         }
         return { file: path, output: output, score: res.score, candidates: res.candidates, directions: res.directions,
                  trails: res.trails, far: res.far, rejected: res.rejected, short: res.short, lengthChecked: res.lengthChecked,
                  extended: res.extended, bridged: res.bridged, bridgedLength: res.bridgedLength,
                  crossDropped: res.crossDropped || 0, crossRatios: res.crossRatios || [], crossFaint: res.crossFaint || 0,
                  crossStar: res.crossStar || 0,
                  geoAdded: res.geoAdded || 0, geoPartial: res.geoPartial || 0,
                  geoExtended: res.geoExtended || 0, geoExtendedLength: res.geoExtendedLength || 0,
                  geoLines: ( res.probes || [] ).filter( function( p ) { return p.geoPass; } ).map( function( p )
                  {
                     var g = p.segments[0], c = Math.cos( g.theta * Math.PI / 180 ), sn = Math.sin( g.theta * Math.PI / 180 );
                     var u0 = Infinity, u1 = -Infinity;
                     for ( var i = 0; i < p.segments.length; ++i ) { u0 = Math.min( u0, p.segments[i].u0 ); u1 = Math.max( u1, p.segments[i].u1 ); }
                     var u = 0.5 * ( u0 + u1 );
                     return { state: p.state || "", ratio: p.ratio === undefined ? null : Math.round( 100 * p.ratio ) / 100,
                              snr: Math.round( 10 * p.height / p.err ) / 10, others: p.others || 0, hw: p.hw,
                              sec: ( p.sections || [] ).map( function( x ) { return Math.round( 10 * x ) / 10; } ),
                              x: Math.round( opt.binning * ( g.centre * c - u * sn ) + W / 2 ),
                              y: Math.round( opt.binning * ( g.centre * sn + u * c ) + H / 2 ),
                              length: Math.round( opt.binning * ( u1 - u0 ) ), angle: Math.round( 100 * g.theta ) / 100 };
                  } ),
                  crossSnr: ( res.probes || [] ).map( function( p ) { return Math.round( 10 * p.height / p.err ) / 10; } ),
                  crossSec: ( res.probes || [] ).map( function( p ) { return ( p.sections || [] ).map( function( x ) { return Math.round( 10 * x ) / 10; } ); } ),
                  pixels: pixels, fraction: pixels / ( W * H ),
                  maskBytes: maskBytes, seconds: ( Date.now() - t0 ) / 1000 + ( found ? found.seconds : 0 ) };
      }
      finally
      {
         win.forceClose();
      }
   }

   // ------------------------------------------------------------- groups

   function percent( x, digits )
   {
      return ( 100 * x ).toFixed( digits === undefined ? 1 : digits ) + "%";
   }

   function share( x )
   {
      // One decimal from 1% up, two significant digits below.
      var p = 100 * x;
      return ( p == 0 ? "0" : p >= 1 ? p.toFixed( 1 ) : p.toPrecision( 2 ) ) + "%";
   }

   function megabytes( bytes )
   {
      return ( bytes / 1048576 ).toFixed( bytes < 10485760 ? 2 : 0 ) + " MB";
   }

   function coverageReport( coverage, opt )
   {
      // Cost of the masks over the area covered by every frame: a pixel that
      // lost k of N frames keeps (N-k)/N of the exposure. Saves coverage.xisf
      // (fraction kept) and coverage.csv; returns the size written.
      var n = coverage.count.length, all = coverage.frames, thr = opt.lowCoverage * all;
      var lost = [], field = 0, mn = all, low = 0, m = new Float32Array( n ), bytes = 0;
      for ( var k = 0; k <= all; ++k ) lost.push( 0 );
      for ( var i = 0; i < n; ++i )
      {
         var c = coverage.count[i];
         m[i] = coverage.before[i] > 0 ? c / coverage.before[i] : 0;
         if ( coverage.before[i] != all )
            continue;
         ++field;
         ++lost[all - c];
         if ( c < mn ) mn = c;
         if ( c < thr ) ++low;
      }
      if ( field == 0 )
      {
         opt.log( "coverage: no pixel covered by every frame" );
         return 0;
      }
      var worst = all - mn, csv = [ "frames_lost,exposure_kept,pixels,field_fraction" ], lostSum = 0, hit = 0;
      for ( var k1 = 1; k1 <= all; ++k1 )
      {
         lostSum += k1 * lost[k1];
         hit += lost[k1];
      }
      opt.log( "data lost overall: " + share( lostSum / ( field * all ) ) + " (masked pixels out of all the pixels of the " +
               all + " frames)" );
      if ( worst > 0 )
         opt.log( "   " + share( hit / field ) + " of the field lost at least one frame, the rest keeps them all:" );
      for ( var k2 = 0; k2 <= all; ++k2 )
         if ( lost[k2] > 0 )
         {
            csv.push( k2 + "," + ( ( all - k2 ) / all ).toFixed( 4 ) + "," + lost[k2] + "," + ( lost[k2] / field ).toFixed( 6 ) );
            if ( k2 > 0 )
               opt.log( "   " + k2 + " of " + all + " frames lost: " + share( lost[k2] / field ) + " of the field, " +
                        lost[k2] + " px (exposure kept there " + percent( ( all - k2 ) / all, 1 ) + ")" );
         }
      if ( low > 0 )
         opt.log( "** " + low + " px keep less than " + percent( opt.lowCoverage, 0 ) + " of the frames" );
      if ( opt.outputDir )
      {
         var cp = opt.outputDir + "/coverage.xisf";
         writeImage( cp, m, coverage.w, coverage.h, 32, true, MASK_HINTS );
         File.writeTextFile( opt.outputDir + "/coverage.csv", csv.join( "\n" ) + "\n" );
         try { bytes = new FileInfo( cp ).size; } catch ( e ) {}
      }
      return bytes;
   }

   // ------------------------------------------------------------- geostationary belt
   // Geostationary trails follow the direction of the belt (constant
   // declination) and often begin or end inside the frame, where the scan,
   // made for lines crossing the frame, does not find them. Near the belt,
   // the mask core searches again along that direction (detectAll, as in
   // ClarkeMask), and its lines go through the cross check.

   function angleGap( a, b )
   {
      var g = Math.abs( a - b ) % 180;
      return Math.min( g, 180 - g );
   }

   function geoSearch( d )
   {
      // Body of a thread (or called in the main thread): the trails of the
      // frame d.path along the direction d.theta and near it, with their
      // probes for the cross check. d: {path, theta, sky, detect, binning,
      // geoSpeed, crossSection, levels, split, crossK, crossSections, geoShare, extend,
      // extendK, extendGap, thread}.
      var t0 = Date.now(), fr = readFrame( d.path ), MC = StarlinkSweeperMaskCore;
      var det = MC.binMean2( fr.data, fr.width, fr.height ), dopt = {};
      fr.data = null;
      if ( d.detect ) for ( var k in d.detect ) dopt[k] = d.detect[k];
      // length of a geostationary trail during the exposure (sidereal rate along a declination
      // circle): lets the core confirm inclined objects. Scale and declination from the
      // astrometric solution when there is one (d.sky), from the header otherwise.
      if ( fr.optics && d.geoSpeed > 0 && !( dopt.expectedLength > 0 ) )
         dopt.expectedLength = d.geoSpeed * ( d.sky ? Math.cos( d.sky.dec * Math.PI / 180 ) : 1 ) * fr.optics.exposure /
                               ( d.sky ? d.sky.scale : fr.optics.scale ) / d.binning;
      if ( d.thread )
         dopt.onGrid = function()
         {
            if ( Thread.current.isAborted )
               throw new Error( "stopped" );
         };
      // one line per trail: collinear trails are not joined here, since the search also finds the
      // spikes of bright stars, and a trail in line with one must not be judged with it
      // at each core threshold in turn (d.levels, highest first): a line lying on one found at a
      // higher threshold is not added again
      // the cell medians of each grid are shared by the thresholds (same image, same grids)
      var levels = d.levels && d.levels.length > 0 ? d.levels : [ dopt.coreK ], r = { trails: [], rejected: [] }, probes = [];
      if ( levels.length > 1 ) dopt.cellCache = {};
      for ( var lv = 0; lv < levels.length; ++lv )
      {
         if ( levels[lv] !== undefined ) dopt.coreK = levels[lv];
         var rl = MC.detectAll( det.data, det.w, det.h, d.theta, dopt ), first = r.trails.slice( 0 );
         for ( var ti = 0; ti < rl.trails.length; ++ti )
            if ( lv == 0 || !alreadyFound( rl.trails[ti], first ) )
               r.trails.push( rl.trails[ti] );
         if ( lv == 0 ) r.rejected = rl.rejected;
      }
      dopt.cellCache = undefined;
      var probeOf = function( key, where )
      {
         var pr = lineProbe( r.trails, [ key ] ), hl = lineHeightLocal( det.data, det.w, det.h, pr );
         pr.trails = [ key ];
         pr.geoPass = true;
         pr.height = hl ? hl.height : NaN;
         pr.err = hl ? hl.err : NaN;
         pr.sections = lineSections( det.data, det.w, det.h, pr, d.crossSection, where );
         return pr;
      };
      var clip = function( t, ua, ub )
      {
         // the part of trail t between ua and ub along it, as a trail of its own
         var c = {}, a = t.theta * Math.PI / 180, cs = Math.cos( a ), sn = Math.sin( a );
         for ( var kc in t ) c[kc] = t[kc];
         c.versions = undefined;
         c.alternatives = undefined;            // versions of the whole line, not of this piece
         c.cutAway = false;                     // a piece of a line cut is a line of its own
         c.pieces = [];
         for ( var pi = 0; pi < t.pieces.length; ++pi )
         {
            var pc = t.pieces[pi], p0 = Math.max( pc.u0, ua ), p1 = Math.min( pc.u1, ub );
            if ( p1 >= p0 ) c.pieces.push( { u0: p0, u1: p1, dLo: pc.dLo, dHi: pc.dHi } );
         }
         if ( c.pieces.length == 0 )
            return null;
         c.uStart = c.pieces[0].u0;
         c.uEnd = c.pieces[c.pieces.length - 1].u1;
         c.length = c.uEnd - c.uStart + 1;
         var sl = t.slope || 0, uMid = 0.5 * ( c.uStart + c.uEnd ), dMid = ( t.centre || 0 ) + sl * ( uMid - ( t.uCentre || 0 ) );
         var dx = sl * cs - sn, dy = sl * sn + cs, nn = Math.sqrt( dx * dx + dy * dy );
         c.geometry = { x: dMid * cs - uMid * sn, y: dMid * sn + uMid * cs, ux: dx / nn, uy: dy / nn,
                        half: 0.5 * ( c.uEnd - c.uStart ) * nn, angle: t.geometry.angle };
         return c;
      };
      var showingVersions = function( versions, ref, margin )
      {
         // a version of a trail found on another grid is followed on its own grid, where a faint
         // stretch of noise may pass for the trail running on: what it adds past each end of the
         // line as followed (ref) is kept only when that part, as a whole, stands at geoVersionK
         // errors or more over its local background on the frame; a part that does not is cut
         // off the version, and a version left adding nothing is dropped
         var g = ref.geometry, out = [];
         var shows = function( part )
         {
            if ( !part ) return false;
            var hl = lineHeightLocal( det.data, det.w, det.h, lineProbe( [ part ], [ 0 ] ) );
            return !!hl && hl.height >= d.geoVersionK * hl.err;
         };
         for ( var v = 0; v < versions.length; ++v )
         {
            var ver = versions[v], a = ver.theta * Math.PI / 180, cs = Math.cos( a ), sn = Math.sin( a );
            var uA = -( g.x - g.half * g.ux ) * sn + ( g.y - g.half * g.uy ) * cs;
            var uB = -( g.x + g.half * g.ux ) * sn + ( g.y + g.half * g.uy ) * cs;
            var lo = Math.min( uA, uB ), hi = Math.max( uA, uB ), u0 = ver.uStart, u1 = ver.uEnd, adds = false;
            if ( u0 < lo - margin )
            {
               if ( shows( clip( ver, u0, Math.floor( lo ) ) ) ) adds = true;
               else u0 = Math.ceil( lo );
            }
            if ( u1 > hi + margin )
            {
               if ( shows( clip( ver, Math.ceil( hi ), u1 ) ) ) adds = true;
               else u1 = Math.floor( hi );
            }
            if ( !adds )
               continue;
            var kept = ( u0 == ver.uStart && u1 == ver.uEnd ) ? ver : clip( ver, u0, u1 );
            if ( kept ) out.push( kept );
         }
         return out;
      };
      var judge = { crossK: d.crossK, crossSections: d.crossSections, geoShare: d.geoShare }, split = 0, splitPieces = 0;
      for ( var key = 0, nLines = r.trails.length; key < nLines; ++key )
      {
         var where = [], pr = probeOf( key, where ), sc = pr.sections, cut = [];
         // the version found on the grid where the trail is strongest as a whole may measure worse
         // section by section than one found on a neighbouring grid (a faint trail, a slightly
         // different angle): when it does not show as an even thin trail, the other versions of the
         // same decision are measured too, and the first one that does is judged instead
         var tk0 = r.trails[key];
         if ( tk0.alternatives && tk0.alternatives.length > 0 && !( pr.height >= d.crossK * pr.err &&
              thinTrail( pr, judge ) && evenTrail( pr, judge ) ) )
         {
            for ( var av0 = 0; av0 < tk0.alternatives.length; ++av0 )
            {
               var alt = tk0.alternatives[av0], ak = {};
               for ( var ka0 in alt ) ak[ka0] = alt[ka0];
               ak.alternatives = [ tk0 ];
               for ( var av1 = 0; av1 < tk0.alternatives.length; ++av1 )
                  if ( av1 != av0 ) ak.alternatives.push( tk0.alternatives[av1] );
               ak.versions = tk0.versions;
               r.trails[key] = ak;
               var wa = [], pa = probeOf( key, wa );
               if ( pa.height >= d.crossK * pa.err && thinTrail( pa, judge ) && evenTrail( pa, judge ) )
               {
                  pr = pa; where = wa; sc = pa.sections;
                  break;
               }
               r.trails[key] = tk0;
            }
         }
         // a line that stands out as a whole and shows on a part of its length only: the runs of
         // sections that show, each a line of its own. A line that shows at both its ends is judged
         // whole; the runs that show serve only to follow it further (see below)
         var bothEnds = false;
         if ( d.split && pr.height >= d.crossK * pr.err && thinTrail( pr, judge ) && !evenTrail( pr, judge, true ) )
         {
            bothEnds = evenTrail( pr, judge );
            for ( var i0 = 0; i0 < sc.length; )
            {
               if ( !( sc[i0] >= d.crossK ) ) { ++i0; continue; }
               var i1 = i0;
               while ( i1 + 1 < sc.length && sc[i1 + 1] >= d.crossK && where[i1 + 1].u0 <= where[i1].u1 + 1 ) ++i1;
               if ( i1 - i0 + 1 >= d.crossSections )
                  cut.push( { u0: where[i0].u0, u1: where[i1].u1 } );
               i0 = i1 + 1;
            }
         }
         if ( cut.length > 0 && bothEnds )
         {
            // a faint trail that fades on a stretch of its length: judged and masked whole, and its
            // pieces followed past their ends as versions of it (a piece may go further than the
            // whole line, where following starts decides how far it goes on a faint broken end)
            var tw = r.trails[key];
            tw.pieceVersions = [];
            for ( var cw = 0; cw < cut.length; ++cw )
            {
               var pw = clip( tw, cut[cw].u0, cut[cw].u1 );
               if ( pw )
               {
                  pw.pieceVersions = undefined;
                  tw.pieceVersions.push( pw );
               }
            }
            cut = [];
         }
         if ( cut.length == 0 )
         {
            probes.push( pr );
            continue;
         }
         // the pieces replace the line: the line itself is no longer judged (index key stays in
         // r.trails, without a probe, and is removed below)
         r.trails[key].cutAway = true;
         ++split;
         for ( var ci = 0; ci < cut.length; ++ci )
         {
            var piece = clip( r.trails[key], cut[ci].u0, cut[ci].u1 );
            if ( !piece )
               continue;
            piece.splitOf = key;
            piece.splitIndex = ci;
            if ( ci + 1 < cut.length && cut[ci + 1].u0 > cut[ci].u1 + 1 )
            {
               var gap = clip( r.trails[key], cut[ci].u1 + 1, cut[ci + 1].u0 - 1 );
               if ( gap )
                  piece.gapAfter = { theta: gap.theta, centre: gap.centre, slope: gap.slope, uCentre: gap.uCentre,
                                     bridge: gap.length, pieces: gap.pieces };
            }
            r.trails.push( piece );
            probes.push( probeOf( r.trails.length - 1 ) );
            ++splitPieces;
         }
      }
      if ( split > 0 )
      {
         // the lines cut are removed, and the probes follow their trails
         var kept = [], map = {};
         for ( var kt = 0; kt < r.trails.length; ++kt )
            if ( !r.trails[kt].cutAway ) { map[kt] = kept.length; kept.push( r.trails[kt] ); }
         for ( var kp = 0; kp < probes.length; ++kp ) probes[kp].trails = [ map[probes[kp].trails[0]] ];
         r.trails = kept;
      }
      // each trail followed past its ends, on a copy: the line is judged as the detector found it
      // (cross check), and the longer trail replaces it only once it is kept as a satellite trail
      if ( d.extend )
      {
         var seg = ( dopt.segment > 0 ) ? dopt.segment : MC.DEFAULTS.segment;
         for ( var e = 0; e < r.trails.length; ++e )
         {
            var t = r.trails[e], c = {};
            for ( var kc in t ) c[kc] = t[kc];
            c.pieces = [];
            for ( var pi = 0; pi < t.pieces.length; ++pi )
               c.pieces.push( { u0: t.pieces[pi].u0, u1: t.pieces[pi].u1, dLo: t.pieces[pi].dLo, dHi: t.pieces[pi].dHi } );
            var more = extendTrail( c, det.data, det.w, det.h, seg, d.extendGap, d.extendK );
            if ( more > 0 )
               t.grown = { pieces: c.pieces, uStart: c.uStart, uEnd: c.uEnd, length: c.length, geometry: c.geometry, added: more };
            // the same trail found on other grids, each followed past its ends too: the following
            // goes segment by segment and stops after a few failed ones, so on a faint broken end
            // where it starts decides how far it goes. A version that goes further than the line
            // (as followed) is masked with it, on its own grid
            var alts = ( t.alternatives || [] ).concat( t.pieceVersions || [] ), reach = more > 0 ? c : t;
            t.grownVersions = [];
            for ( var av = 0; av < alts.length; ++av )
            {
               var al = alts[av], ac = {};
               for ( var ka in al ) ac[ka] = al[ka];
               ac.pieces = [];
               for ( var ap = 0; ap < al.pieces.length; ++ap )
                  ac.pieces.push( { u0: al.pieces[ap].u0, u1: al.pieces[ap].u1, dLo: al.pieces[ap].dLo, dHi: al.pieces[ap].dHi } );
               if ( extendTrail( ac, det.data, det.w, det.h, seg, d.extendGap, d.extendK ) > 0 )
               {
                  ac.alternatives = undefined;
                  ac.versions = undefined;
                  t.grownVersions.push( ac );
               }
            }
            t.grownVersions = furthestVersions( showingVersions( t.grownVersions, reach, 0.25 * seg ), reach, 0.25 * seg );
            t.alternatives = undefined;
            t.pieceVersions = undefined;
         }
      }
      return { trails: r.trails, reported: r.rejected.length, probes: probes, scale: frameScale( det.data ),
               split: split, splitPieces: splitPieces,
               width: fr.width, height: fr.height, seconds: ( Date.now() - t0 ) / 1000 };
   }

   function skyGeometry( path )
   {
      // {theta, scale, dec} from the astrometric solution of a frame: normal
      // angle of the constant-declination direction at the image centre (deg),
      // image scale (arcsec/px) and declination (deg); null without a solution.
      var ws = ImageWindow.open( path, "", "", true );
      if ( ws.length < 1 )
         return null;
      try
      {
         var win = ws[0];
         if ( !win.hasAstrometricSolution )
            return null;
         var img = win.mainView.image, cx = img.width / 2, cy = img.height / 2;
         var c = win.imageToCelestial( cx, cy ), dra = 0.05 / Math.max( Math.cos( c.y * Math.PI / 180 ), 0.01 );
         var a = win.celestialToImage( c.x - dra, c.y ), b = win.celestialToImage( c.x + dra, c.y );
         if ( !a || !b )
            return null;
         var q = win.imageToCelestial( cx + 10, cy ), r = Math.PI / 180;
         var cosd = Math.sin( c.y * r ) * Math.sin( q.y * r ) + Math.cos( c.y * r ) * Math.cos( q.y * r ) * Math.cos( ( q.x - c.x ) * r );
         return { theta: StarlinkSweeperMaskCore.normalAngle( b.x - a.x, b.y - a.y ),
                  scale: Math.acos( Math.min( 1, cosd ) ) / r * 3600 / 10, dec: c.y, width: img.width, height: img.height };
      }
      finally
      {
         for ( var i = 0; i < ws.length; ++i ) ws[i].forceClose();
      }
   }

   function trailDirection( found, frames, opt )
   {
      // Direction shared by the trails found on the frames of the belt: the
      // angle with trails within geoSpread on the most frames, when at least
      // geoMinFrames. Geostationary satellites show on many frames along one
      // direction; a train of low-orbit satellites on one or two. Returns
      // {theta, frames, trails} or null.
      var all = [];
      for ( var i = 0; i < frames.length; ++i )
      {
         // the trails as the scan found them, before its lines were compared with the other frames
         var res = found[frames[i]].result, tr = res.scanAngles;
         if ( !tr )
         {
            tr = [];
            for ( var t0 = 0; t0 < res.trails.length; ++t0 ) tr.push( res.trails[t0].geometry.angle );
         }
         for ( var t = 0; t < tr.length; ++t ) all.push( { angle: ( ( tr[t] % 180 ) + 180 ) % 180, frame: frames[i] } );
      }
      var best = null;
      for ( var a = 0; a < all.length; ++a )
      {
         var seen = {}, nf = 0, near = [];
         for ( var b = 0; b < all.length; ++b )
            if ( angleGap( all[a].angle, all[b].angle ) <= opt.geoSpread )
            {
               // angles unwrapped around the centre, for the median
               var x = all[b].angle;
               if ( x - all[a].angle > 90 ) x -= 180; else if ( all[a].angle - x > 90 ) x += 180;
               near.push( x );
               if ( !seen[all[b].frame] ) { seen[all[b].frame] = true; ++nf; }
            }
         if ( !best || nf > best.frames || ( nf == best.frames && near.length > best.trails ) )
         {
            near.sort( function( p, q ) { return p - q; } );
            best = { theta: ( ( near[near.length >> 1] % 180 ) + 180 ) % 180, frames: nf, trails: near.length };
         }
      }
      return best && best.frames >= opt.geoMinFrames ? best : null;
   }

   function directionVotes( paths, thetas, opt )
   {
      // Trails found along each direction of thetas on up to three frames
      // (first, middle, last): [{trails, strength}] per direction.
      var picks = [], out = [], MC = StarlinkSweeperMaskCore;
      [ 0, paths.length >> 1, paths.length - 1 ].forEach( function( i ) { if ( picks.indexOf( i ) < 0 ) picks.push( i ); } );
      for ( var t = 0; t < thetas.length; ++t ) out.push( { trails: 0, strength: 0 } );
      for ( var k = 0; k < picks.length; ++k )
         try
         {
            var fr = readFrame( paths[picks[k]] ), det = MC.binMean2( fr.data, fr.width, fr.height );
            fr.data = null;
            for ( var t2 = 0; t2 < thetas.length; ++t2 )
            {
               var r = MC.detect( det.data, det.w, det.h, thetas[t2], geoOptions( opt ) );
               out[t2].trails += r.trails.length;
               for ( var q = 0; q < r.trails.length; ++q ) out[t2].strength += r.trails[q].strength;
            }
            if ( opt.onProgress ) opt.onProgress();
         }
         catch ( e ) {}
      return out;
   }

   function headerDirections( paths, found, opt )
   {
      // Directions of the geostationary belt (normal angles, deg) from the
      // rotation angle of the camera in the header: the constant-declination
      // direction lies at 90 - angle, or at 90 + angle on a mirrored image,
      // which the header does not tell: both are returned. The registered
      // frames have the geometry of the reference and keep their own headers:
      // the angle is read from the reference, or, without it, from the frames
      // when they agree (modulo 180, within geoHeaderSpread). OBJCTROT first;
      // ROTATANG gives two more directions when it differs from it. Returns
      // {thetas, from} or null.
      var names = [ "OBJCTROT", "ROTATANG" ], ref = -1, angle = {}, apart = [], source = "";
      if ( opt.reference )
         for ( var i = 0; i < paths.length && ref < 0; ++i )
            if ( paths[i] == opt.reference && found[i] && found[i].result.rotation ) ref = i;
      for ( var n = 0; n < names.length; ++n )
      {
         var name = names[n];
         angle[name] = NaN;
         if ( ref >= 0 )
         {
            angle[name] = found[ref].result.rotation[name];
            continue;
         }
         var first = NaN, same = true;
         for ( var f = 0; f < found.length && same; ++f )
         {
            var r = found[f] ? found[f].result.rotation : null;
            if ( !r || r[name] != r[name] )
               continue;
            if ( first != first ) first = r[name];
            else if ( angleGap( first, r[name] ) > opt.geoHeaderSpread ) same = false;
         }
         if ( same ) angle[name] = first;
         else apart.push( name );
      }
      if ( apart.length > 0 )
         opt.log( "** the frames of the group do not agree on " + apart.join( " and " ) + " in their headers, and the " +
                  "registration reference is not known: not used for the direction of the geostationary belt" );
      var list = [];
      if ( angle.OBJCTROT == angle.OBJCTROT )
         list.push( "OBJCTROT" );
      if ( angle.ROTATANG == angle.ROTATANG &&
           !( list.length > 0 && angleGap( angle.OBJCTROT, angle.ROTATANG ) <= opt.geoHeaderSpread ) )
         list.push( "ROTATANG" );
      if ( list.length == 0 )
         return null;
      var thetas = [], add = function( t )
      {
         t = ( ( t % 180 ) + 180 ) % 180;
         for ( var k = 0; k < thetas.length; ++k )
            if ( angleGap( thetas[k], t ) <= opt.geoSpread ) return;
         thetas.push( t );
      };
      for ( var q = 0; q < list.length; ++q )
      {
         add( 90 - angle[list[q]] );
         add( 90 + angle[list[q]] );
         source += ( q > 0 ? " and " : "" ) + list[q] + " " + angle[list[q]].toFixed( 2 );
      }
      return { thetas: thetas, from: "the rotation of the camera in the header" +
               ( ref >= 0 ? " of the reference " + baseName( paths[ref] ) : "s" ) + " (" + source + "), which does not tell " +
               "whether the image is mirrored" + ( list.length > 1 ? " and holds two angles" : "" ) };
   }

   function geoDirection( paths, found, frames, opt )
   {
      // Direction of the geostationary belt on the frames of a registered
      // group (normal angle, deg), or null when nothing tells it: opt.geoTheta,
      // else the astrometric solution of the reference or of the first frames
      // (a mirrored solution gives 180 - theta: the trails found by the scan,
      // or a search along both directions, tell which), else the direction
      // shared by the trails found on at least geoMinFrames frames, else the
      // directions given by the rotation angle in the header (thetas: the
      // angle and its mirror, all searched).
      if ( opt.geoTheta !== null && opt.geoTheta !== undefined )
         return { theta: opt.geoTheta, sky: null, from: "the caller" };
      var cand = ( opt.reference ? [ opt.reference ] : [] ).concat( paths.slice( 0, 3 ) ), sky = null, skyFrame = "";
      for ( var i = 0; sky === null && i < cand.length; ++i )
      {
         try { sky = skyGeometry( cand[i] ); } catch ( e ) { sky = null; }
         if ( sky !== null ) skyFrame = baseName( cand[i] );
      }
      var own = trailDirection( found, frames, opt );
      if ( sky === null )
      {
         if ( own === null )
         {
            var hd = opt.geoHeader ? headerDirections( paths, found, opt ) : null;
            return hd === null ? null : { theta: hd.thetas[0], thetas: hd.thetas, sky: null, from: hd.from, header: true };
         }
         return { theta: own.theta, sky: null, from: "the " + own.trails + " trail(s) found along it on " + own.frames +
                  " frames (no astrometric solution in the group)" };
      }
      var theta = sky.theta, mirror = ( 180 - theta ) % 180, maxAngle = geoOptions( opt ).maxAngle;
      var from = "the astrometric solution of " + skyFrame;
      if ( angleGap( theta, mirror ) > maxAngle )
      {
         var mirrored = false;
         if ( own !== null && angleGap( own.theta, theta ) > opt.geoNear && angleGap( own.theta, mirror ) <= opt.geoNear )
            mirrored = true;
         else if ( own === null || angleGap( own.theta, theta ) > opt.geoNear )
         {
            var beltPaths = [];
            for ( var k = 0; k < frames.length; ++k ) beltPaths.push( paths[frames[k]] );
            var v = directionVotes( beltPaths, [ theta, mirror ], opt );
            mirrored = v[1].trails >= 2 && v[1].strength > 2 * v[0].strength;
         }
         if ( mirrored )
         {
            opt.log( "** the astrometric solution of " + skyFrame + " looks mirrored (flipped): the trails lie along " +
                     mirror.toFixed( 2 ) + " deg (its mirror), not " + theta.toFixed( 2 ) + " deg; the mirror is taken" );
            theta = mirror;
            from += " (mirrored)";
         }
      }
      return { theta: theta, sky: sky, from: from };
   }

   function furthestVersions( cands, ref, margin )
   {
      // Of the trails cands lying on the line of ref, the one that reaches
      // furthest past each end of ref, when more than margin px past it (as
      // StarlinkSweeperMaskCore's extendsBeyond): at most two versions, one per
      // end. The others add only width.
      var r = ref.geometry, best = [ null, null ], over = [ margin, margin ];
      for ( var q = 0; q < cands.length; ++q )
      {
         var g = cands[q].geometry, c = ( g.x - r.x ) * r.ux + ( g.y - r.y ) * r.uy;
         var h = g.half * Math.abs( g.ux * r.ux + g.uy * r.uy ), hi = c + h - r.half, lo = -r.half - ( c - h );
         if ( hi > over[0] ) { over[0] = hi; best[0] = cands[q]; }
         if ( lo > over[1] ) { over[1] = lo; best[1] = cands[q]; }
      }
      var out = [];
      if ( best[0] ) out.push( best[0] );
      if ( best[1] && best[1] !== best[0] ) out.push( best[1] );
      return out;
   }

   function longerOnTrail( a, own, opt )
   {
      // a: a line of the belt search lying on the trails of own (alreadyFound),
      // with what following it past its ends gave (a.grown, a.grownVersions).
      // Each of those that reaches more than a quarter segment past an end of
      // the trail of own it lies on becomes a version of that trail (masked with
      // it, on its own grid). Returns the number of versions added.
      var seg = ( opt.geoDetect && opt.geoDetect.segment > 0 ) ? opt.geoDetect.segment : StarlinkSweeperMaskCore.DEFAULTS.segment;
      var cands = [];
      if ( a.grown )
      {
         var c = {};
         for ( var k in a ) c[k] = a[k];
         c.pieces = a.grown.pieces; c.uStart = a.grown.uStart; c.uEnd = a.grown.uEnd;
         c.length = a.grown.length; c.geometry = a.grown.geometry;
         c.grown = null; c.grownVersions = null; c.versions = undefined; c.alternatives = undefined;
         cands.push( c );
      }
      if ( a.grownVersions ) cands = cands.concat( a.grownVersions );
      if ( cands.length == 0 )
         return 0;
      // the trail of own that a lies on: the one holding most of its points
      var ga = a.geometry, best = null, most = 0;
      for ( var o = 0; o < own.length; ++o )
      {
         var gb = own[o].geometry, on = 0;
         for ( var i = 0; i < 21; ++i )
         {
            var u = ga.half * ( i / 10 - 1 ), dx = ga.x + u * ga.ux - gb.x, dy = ga.y + u * ga.uy - gb.y;
            if ( Math.abs( -dx * gb.uy + dy * gb.ux ) <= 0.5 * Math.max( a.width, own[o].width ) + 8 &&
                 Math.abs( dx * gb.ux + dy * gb.uy ) <= gb.half + 16 ) ++on;
         }
         if ( on > most ) { most = on; best = own[o]; }
      }
      if ( !best )
         return 0;
      var more = furthestVersions( cands, best, 0.25 * seg );
      if ( more.length > 0 ) best.versions = ( best.versions || [] ).concat( more );
      return more.length;
   }

   function alreadyFound( a, own )
   {
      // Whether trail a lies on the trails of own (found by the scan): at
      // least 80% of 21 points along it are on one of them, within its width
      // and its extent. The same trail found along a neighbouring direction
      // of the search crosses it at a small angle and is not added again.
      var ga = a.geometry, on = 0, n = 21;
      for ( var i = 0; i < n; ++i )
      {
         var u = ga.half * ( 2 * i / ( n - 1 ) - 1 ), x = ga.x + u * ga.ux, y = ga.y + u * ga.uy, hit = false;
         for ( var o = 0; o < own.length && !hit; ++o )
         {
            var gb = own[o].geometry, dx = x - gb.x, dy = y - gb.y;
            hit = Math.abs( -dx * gb.uy + dy * gb.ux ) <= 0.5 * Math.max( a.width, own[o].width ) + 8 &&
                  Math.abs( dx * gb.ux + dy * gb.uy ) <= gb.half + 16;
         }
         if ( hit ) ++on;
      }
      return on >= 0.8 * n;
   }

   function geoPass( paths, found, opt, nth )
   {
      // Second search, along the geostationary belt, on the frames whose
      // field may hold it. The trails it adds (those the scan does not mask)
      // join found[f].result.trails, with their probes (geoPass) for the
      // cross check. Returns {theta, frames, added} or null when not made.
      var frames = [], unknown = [];
      for ( var f = 0; f < found.length; ++f )
         if ( found[f] )
         {
            if ( found[f].result.belt == "in" ) frames.push( f );
            else if ( found[f].result.belt == "unknown" ) unknown.push( f );
         }
      if ( frames.length == 0 && unknown.length == 0 )
         return null;
      // its lines are kept only when compared with the other frames: not made when they cannot be
      var all = 0, same = true, first = null;
      for ( var f0 = 0; f0 < found.length; ++f0 )
         if ( found[f0] )
         {
            ++all;
            if ( !first ) first = found[f0];
            else if ( found[f0].width != first.width || found[f0].height != first.height ) same = false;
         }
      if ( all < opt.crossMinFrames || !same )
      {
         opt.log( "** " + ( frames.length + unknown.length ) + " frame(s) near the geostationary belt or without position: " +
                  "geostationary trails beginning or ending inside the frame are not searched, since the lines found " +
                  "could not be compared with the other frames (" +
                  ( same ? all + " frame(s) in the group, at least " + opt.crossMinFrames + " needed" : "frames of different sizes" ) + ")" );
         return null;
      }
      var dir = geoDirection( paths, found, frames.concat( unknown ), opt );
      if ( dir && dir.sky && unknown.length > 0 )
      {
         // headers without declination or scale: the solution tells where the field is
         var z = beltZone( [ { name: "DEC", value: dir.sky.dec }, { name: "EXPTIME", value: 1 },
                             { name: "XPIXSZ", value: dir.sky.scale }, { name: "FOCALLEN", value: 206.265 } ],
                           dir.sky.width, dir.sky.height );
         if ( z == "in" ) frames = frames.concat( unknown ).sort( function( a, b ) { return a - b; } );
      }
      else if ( unknown.length > 0 )
         opt.log( "** " + unknown.length + " frame(s) without declination or image scale in the header, and no astrometric " +
                  "solution in the group: if their field holds the geostationary belt, the geostationary trails " +
                  "beginning or ending inside the frame are not searched (add DEC, FOCALLEN and XPIXSZ)" );
      if ( frames.length == 0 )
         return null;
      if ( dir === null )
      {
         opt.log( "** " + frames.length + " frame(s) near the geostationary belt, but nothing tells its direction (no " +
                  "astrometric solution in the group, no trails along one direction on " + opt.geoMinFrames +
                  " frames, no rotation angle in the headers): geostationary trails beginning or ending inside the " +
                  "frame are not searched" );
         return null;
      }
      var thetas = dir.thetas || [ dir.theta ], along = "";
      for ( var a = 0; a < thetas.length; ++a )
         along += ( a == 0 ? "" : a == thetas.length - 1 ? " and " : ", " ) + thetas[a].toFixed( 2 );
      opt.log( "geostationary belt: " + frames.length + " frame(s) searched again along " + along +
               " deg, direction from " + dir.from );
      var gpaths = [], data = { theta: dir.theta, sky: dir.sky ? { dec: dir.sky.dec, scale: dir.sky.scale } : null,
                               detect: geoOptions( opt ), levels: geoLevels( opt ), binning: opt.binning, geoSpeed: opt.geoSpeed,
                               crossSection: opt.crossSection, extend: opt.geoExtend, extendK: opt.extendK,
                               extendGap: opt.extendGap, split: opt.geoSplit, crossK: opt.crossK,
                               crossSections: opt.crossSections, geoShare: opt.geoShare, geoVersionK: opt.geoVersionK };
      for ( var i = 0; i < frames.length; ++i ) gpaths.push( paths[frames[i]] );
      var n = Math.min( nth, gpaths.length * thetas.length ), pool = null, added = 0, hit = {}, hits = 0, T0 = Date.now();
      var cutLines = 0, cutPieces = 0;
      try
      {
         // one search per frame and direction, all in one queue of threads (no wait between the
         // directions); their results are taken direction by direction, frame by frame
         if ( n > 1 )
         {
            var td = {}, tasks = [], each = [];
            for ( var key in data ) td[key] = data[key];
            td.thread = true;
            for ( var d0 = 0; d0 < thetas.length; ++d0 )
               for ( var j0 = 0; j0 < gpaths.length; ++j0 )
               {
                  tasks.push( gpaths[j0] );
                  each.push( { theta: thetas[d0] } );
               }
            pool = detectionPool( tasks, td, n, function()
            {
               if ( opt.onProgress ) opt.onProgress();
               return !!( opt.abort && opt.abort() );
            }, geoSearch, each );
         }
         for ( var d = 0; d < thetas.length; ++d )
         {
            // a line found along an earlier direction is not added again
            data.theta = thetas[d];
            for ( var j = 0; j < frames.length; ++j )
            {
               if ( opt.abort && opt.abort() )
                  return null;
               var g = null;
               if ( pool )
                  try { g = pool.result( d * gpaths.length + j ); } catch ( e ) { g = null; threadFailed( opt, gpaths[j], "belt search", e ); }
               if ( g === false )
                  return null;
               if ( !g )
                  try
                  {
                     var sd = {};
                     for ( var key2 in data ) sd[key2] = data[key2];
                     sd.path = gpaths[j];
                     g = geoSearch( sd );
                  }
                  catch ( e2 )
                  {
                     opt.log( "** " + baseName( gpaths[j] ) + " not searched along the belt: " + e2.message );
                     continue;
                  }
               var fd = found[frames[j]], res = fd.result;
               if ( g.width != fd.width || g.height != fd.height )
                  continue;
               var n0 = res.trails.length, map = {}, own = res.trails.slice( 0 ), count = 0;
               res.probes = res.probes || [];
               for ( var p = 0; p < g.probes.length; ++p )
               {
                  // a line that the scan found and masks is not added again; one that the scan found too
                  // and left unmasked (at the same place on the other frames) is judged here on its own
                  var pr = g.probes[p], fresh = false;
                  for ( var t = 0; t < pr.trails.length && !fresh; ++t )
                  {
                     if ( !alreadyFound( g.trails[pr.trails[t]], own ) ) fresh = true;
                  }
                  if ( !fresh )
                  {
                     // already masked by the scan: but the line may have been followed further than
                     // the scan's trail past one of its ends (faint, broken end: how far the following
                     // goes depends on where it starts), and that part is masked with the scan's trail
                     for ( var t3 = 0; t3 < pr.trails.length; ++t3 )
                        longerOnTrail( g.trails[pr.trails[t3]], own, opt );
                     continue;
                  }
                  var idx = [];
                  for ( var t2 = 0; t2 < pr.trails.length; ++t2 )
                  {
                     var gi = pr.trails[t2];
                     if ( map[gi] === undefined )
                     {
                        map[gi] = res.trails.length;
                        g.trails[gi].geoPass = true;
                        if ( g.trails[gi].splitOf !== undefined )
                           g.trails[gi].splitOf = d + ":" + g.trails[gi].splitOf;   // one line of one search
                        res.trails.push( g.trails[gi] );
                        ++count;
                     }
                     idx.push( map[gi] );
                  }
                  pr.trails = idx;
                  res.probes.push( pr );
               }
               if ( !( res.scale > 0 ) ) res.scale = g.scale;
               res.geoAdded = ( d > 0 ? res.geoAdded || 0 : 0 ) + count;
               fd.seconds += g.seconds;
               added += count;
               cutLines += g.split || 0;
               cutPieces += g.splitPieces || 0;
               if ( count > 0 && !hit[j] ) { hit[j] = true; ++hits; }
            }
         }
      }
      finally
      {
         if ( pool ) pool.stop();
      }
      opt.log( "geostationary belt: " + added + " line(s) found on " + hits + " frame(s), to be compared with the other " +
               "frames (" + ( ( Date.now() - T0 ) / 1000 ).toFixed( 1 ) + " s)" );
      if ( cutLines > 0 )
         opt.log( "geostationary belt: " + cutLines + " line(s) showing on a part of their length only cut into " +
                  cutPieces + " piece(s) that show, each compared alone" );
      return { theta: dir.theta, thetas: thetas, header: !!dir.header, frames: frames.length, added: added };
   }

   function geoVerified( found, opt )
   {
      // After the cross check: of the trails added by the search along the
      // belt, only those the cross check found on their frame and not on the
      // others stay. A line it could not judge (not measured, too few frames
      // with data along it, check not made) is not masked: most of what the
      // search finds is not a satellite trail, and the log says how many
      // were left out unchecked.
      var unchecked = 0, kept = 0, partial = 0, where = [], bridges = 0;
      for ( var f = 0; f < found.length; ++f )
      {
         if ( !found[f] )
            continue;
         var res = found[f].result, probes = res.probes || [], keep = [], removed = 0;
         for ( var k = 0; k < probes.length; ++k )
            if ( probes[k].geoPass && probes[k].state != "trail" && probes[k].state != "sky" && probes[k].state != "faint" &&
                 probes[k].state != "partial" )
               ++unchecked;
         if ( res.geoPartial > 0 )
         {
            partial += res.geoPartial;
            where.push( f + 1 );
         }
         // two pieces of one line both kept: the gap between them is masked, as between the pieces
         // of a trail of the scan (a bridge drawn with the first of the two)
         for ( var ta = 0; ta < res.trails.length; ++ta )
         {
            var pa = res.trails[ta];
            if ( !( pa.geoPass && pa.geoKept && pa.gapAfter ) )
               continue;
            for ( var tb = 0; tb < res.trails.length; ++tb )
            {
               var pb = res.trails[tb];
               if ( pb.geoPass && pb.geoKept && pb.splitOf === pa.splitOf && pb.splitIndex == pa.splitIndex + 1 )
               {
                  pa.versions = ( pa.versions || [] ).concat( [ pa.gapAfter ] );
                  res.bridged = ( res.bridged || 0 ) + 1;
                  res.bridgedLength = ( res.bridgedLength || 0 ) + pa.gapAfter.bridge * opt.binning;
                  bridges += 1;
                  break;
               }
            }
            pa.gapAfter = null;
         }
         for ( var t = 0; t < res.trails.length; ++t )
            if ( !res.trails[t].geoPass || res.trails[t].geoKept )
            {
               keep.push( res.trails[t] );
               if ( res.trails[t].geoPass ) ++kept;
            }
            else
               ++removed;
         if ( removed > 0 )
            res.trails = keep;
      }
      if ( unchecked > 0 )
         opt.log( "** " + unchecked + " line(s) found along the geostationary belt could not be compared with the other " +
                  "frames (not measurable, or too few frames with data at their place): not masked, unchecked" );
      if ( partial > 0 )
         opt.log( "** " + partial + " line(s) found along the geostationary belt stand out on their frame and are absent " +
                  "from the other frames, but show over less than three quarters of their length: not masked, unsure " +
                  "(frame" + ( where.length > 1 ? "s " : " " ) + where.join( ", " ) + " of the list below)" );
      if ( bridges > 0 )
         opt.log( "geostationary belt: " + bridges + " gap(s) masked between two pieces of one line both kept" );
      return kept;
   }

   function groupSky( paths, opt, nth )
   {
      // Fixed sky of a registered group at the scale of the scan: the median
      // of opt.skyFrames frames spread over the group (StarlinkSweeperScan
      // .fixedSky), {data, known, w, h, frames}, or null when it is not asked,
      // not possible or stopped (the log says why): the frames are then
      // scanned as they are.
      if ( !opt.fixedSky )
         return null;
      if ( !opt.crossCheck )
      {
         opt.log( "fixed sky not removed before the scan: it needs the comparison with the other frames" );
         return null;
      }
      var least = Math.max( opt.skyMinFrames, opt.crossMinFrames );
      if ( paths.length < least )
      {
         opt.log( "fixed sky not removed before the scan: " + paths.length + " frame(s) in the group, at least " +
                  least + " needed" );
         return null;
      }
      var T0 = Date.now(), m = Math.min( paths.length, Math.max( opt.skyFrames, least ) ), refs = [];
      for ( var j = 0; j < m; ++j )
         refs.push( paths[m > 1 ? Math.round( j * ( paths.length - 1 ) / ( m - 1 ) ) : 0] );
      var n = Math.min( nth, refs.length ), pool = null, frames = [], invalids = [], w = 0, h = 0;
      try
      {
         if ( n > 1 )
            pool = detectionPool( refs, {}, n, function()
            {
               if ( opt.onProgress ) opt.onProgress();
               return !!( opt.abort && opt.abort() );
            }, scanFrame );
         for ( var i = 0; i < refs.length; ++i )
         {
            var r = null;
            if ( opt.abort && opt.abort() )
               return null;
            if ( pool )
               try { r = pool.result( i ); } catch ( e ) { r = null; threadFailed( opt, refs[i], "fixed sky", e ); }
            if ( r === false )
               return null;
            if ( !r )
               try
               {
                  var fr = readFrame( refs[i] );
                  var b8 = StarlinkSweeperScan.binMeanNoData( fr.data, fr.width, fr.height, StarlinkSweeperScan.FINE_BIN );
                  r = { data: b8.data, invalid: b8.invalid, w: b8.w, h: b8.h };
               }
               catch ( e2 )
               {
                  opt.log( "** " + baseName( refs[i] ) + " not read for the fixed sky: " + e2.message );
                  continue;
               }
            if ( frames.length == 0 ) { w = r.w; h = r.h; }
            if ( r.w != w || r.h != h )
            {
               opt.log( "** fixed sky not removed before the scan: frames of different sizes (not registered together)" );
               return null;
            }
            frames.push( r.data );
            invalids.push( r.invalid );
         }
      }
      finally
      {
         if ( pool ) pool.stop();
      }
      if ( frames.length < least )
      {
         opt.log( "** fixed sky not removed before the scan: " + frames.length + " frame(s) read, at least " + least + " needed" );
         return null;
      }
      var sky = StarlinkSweeperScan.fixedSky( frames, invalids, w * h );
      opt.log( "fixed sky of the group (median of " + frames.length + " frames) removed from each frame before the scan (" +
               ( ( Date.now() - T0 ) / 1000 ).toFixed( 1 ) + " s)" );
      if ( sky.thin > 0 )
         opt.log( "   " + ( 100 * sky.thin / ( w * h ) ).toFixed( 2 ) + "% of the field covered by fewer than " +
                  StarlinkSweeperScan.SKY_MIN_FRAMES + " of these frames: left out of the scan there" );
      return { data: sky.data, known: sky.known, w: w, h: h, frames: frames.length };
   }

   function dropStarLines( found )
   {
      // The lines of the scan on a saturated star (fixed sky removed) that
      // were not judged by the comparison with the other frames are not
      // masked: used when that comparison was not made. Returns their number.
      var dropped = 0;
      for ( var f = 0; f < found.length; ++f )
      {
         if ( !found[f] ) continue;
         var rs = found[f].result, probes = rs.probes || [], drop = {}, any = false;
         for ( var k = 0; k < probes.length; ++k )
            if ( probes[k].star && !probes[k].geoPass && probes[k].state != "trail" )
            {
               for ( var t = 0; t < probes[k].trails.length; ++t ) drop[probes[k].trails[t]] = true;
               probes[k].state = "star";
               any = true;
               ++dropped;
            }
         if ( !any ) continue;
         var keep = [];
         for ( var t2 = 0; t2 < rs.trails.length; ++t2 )
            if ( !drop[t2] ) keep.push( rs.trails[t2] );
         rs.trails = keep;
         rs.crossStar = ( rs.crossStar || 0 ) + 1;
      }
      return dropped;
   }

   function detectHere( path, opt )
   {
      // Detection of one frame in the main thread (as frameDetection).
      var t0 = Date.now(), fr = readFrame( path ), res;
      StarlinkSweeperScan.setAbort( opt.abort );
      try
      {
         res = detectFrame( fr.data, fr.width, fr.height, detectData( opt ), StarlinkSweeperScan, StarlinkSweeperMaskCore,
                            fr.optics );
      }
      finally
      {
         StarlinkSweeperScan.setAbort( null );
      }
      res.belt = fr.belt;
      res.rotation = fr.rotation;
      return { result: res, width: fr.width, height: fr.height, seconds: ( Date.now() - t0 ) / 1000 };
   }

   function crossCheck( paths, found, opt, nth, belt )
   {
      // Cross check of the lines kept on the frames of a registered group.
      // Each line (chain of trails, detectFrame probes) is measured again
      // along the same vector (angle, position, ends) on other frames of the
      // group, read again at the resolution of the detection. A satellite
      // crosses a place of the sky once: nothing is there on the other
      // frames. A line found there too is part of the sky, and a line that
      // does not show as a thin trail on its own frame (crossK) is not a
      // satellite trail either: their trails are removed from found[f].result.
      // A line that cannot be measured is kept. Made in two calls: the lines
      // of the scan first (belt false), then, once the search along the belt
      // has added its own, those lines alone (belt true). Returns {lines,
      // dropped, faint, frames} or null when the check is skipped (the log
      // says why). A line of the scan on a saturated star (fixed sky removed,
      // probe.star) is compared in every case, and not masked when it cannot
      // be (dropStarLines when the check is skipped).
      var T0 = Date.now(), frames = [], lines = [], faint = [], inBelt = 0, unknown = 0, geo = 0, stars = [];
      for ( var f = 0; f < found.length; ++f )
         if ( found[f] ) frames.push( f );
      for ( var i = 0; i < frames.length; ++i )
      {
         var res = found[frames[i]].result, probes = res.probes || [];
         // without declination or image scale in the header, nothing tells where the field lies, and
         // the search along the belt may not be made for the frame: its lines are masked as found
         var nearBelt = res.belt != "out" && ( opt.crossBelt || res.belt != "in" ), uncompared = 0;
         for ( var k = 0; k < probes.length; ++k )
         {
            var pk = probes[k];
            if ( !!pk.geoPass != !!belt )
               continue;                                // judged in the other call
            if ( pk.geoPass )
            {
               // found by the search along the belt: as outside the belt, it must show as a thin trail
               // on its frame, here along most of its length too (the search also joins the spikes of
               // two stars), and be absent from the other frames (a line of the sky is there on most
               // frames, another satellite along the belt on a few at most), within geoRatio
               if ( !( res.scale > 0 && pk.height == pk.height && pk.err > 0 ) )
                  pk.state = "unmeasured";              // not measurable on its frame: not masked (geoVerified)
               else if ( pk.height >= opt.crossK * pk.err && thinTrail( pk, opt ) )
                  lines.push( { frame: frames[i], probe: k, height: pk.height / res.scale,
                                line: { segments: pk.segments, hw: pk.hw } } );
               else
               {
                  faint.push( { frame: frames[i], probe: k } );
                  pk.state = "faint";
               }
               continue;
            }
            if ( nearBelt && !pk.star )
            {
               // found by the scan where the field may hold the geostationary belt: masked
               ++uncompared;
               continue;
            }
            if ( pk.geo && !pk.star )
            {
               ++geo;                                   // a whole geostationary trail: masked
               continue;
            }
            if ( !( res.scale > 0 && pk.height == pk.height && pk.err > 0 ) )
            {
               if ( pk.star )
                  stars.push( { frame: frames[i], probe: k } );   // on a saturated star and not measurable: not masked
               continue;                                // not measured on its frame: kept
            }
            if ( thinTrail( pk, opt ) )
               lines.push( { frame: frames[i], probe: k, height: pk.height / res.scale,
                             line: { segments: pk.segments, hw: pk.hw } } );
            else
               faint.push( { frame: frames[i], probe: k } );
         }
         if ( uncompared > 0 )
         {
            if ( res.belt == "in" ) ++inBelt; else ++unknown;
         }
      }
      if ( inBelt > 0 )
         opt.log( inBelt + " frame(s) with trails near the geostationary belt (declination from the header): the lines " +
                  "found by the scan are not compared with the other frames, all masked" );
      if ( unknown > 0 )
         opt.log( "** " + unknown + " frame(s) with trails without declination or image scale in the header: the lines " +
                  "found by the scan are not compared with the other frames, all masked (add DEC, FOCALLEN and XPIXSZ)" );
      if ( geo > 0 )
         opt.log( geo + " whole geostationary trail(s) masked without comparison" );
      if ( lines.length == 0 && faint.length == 0 && stars.length == 0 )
         return { lines: 0, dropped: 0, faint: 0, frames: 0 };
      if ( frames.length < opt.crossMinFrames )
      {
         opt.log( "** lines not compared with the other frames: " + frames.length + " frame(s) in the group, at least " +
                  opt.crossMinFrames + " needed" );
         return null;
      }
      var W = found[frames[0]].width, H = found[frames[0]].height;
      for ( var i2 = 1; i2 < frames.length; ++i2 )
         if ( found[frames[i2]].width != W || found[frames[i2]].height != H )
         {
            opt.log( "** lines not compared with the other frames: frames of different sizes (not registered together)" );
            return null;
         }
      // frames read again, spread over the group
      var m = lines.length > 0 ? Math.min( frames.length, opt.crossFrames ) : 0, refs = [];
      for ( var j = 0; j < m; ++j )
         refs.push( frames[m > 1 ? Math.round( j * ( frames.length - 1 ) / ( m - 1 ) ) : 0] );
      var data = { lines: [] };
      for ( var l = 0; l < lines.length; ++l ) data.lines.push( lines[l].line );
      var measured = [], refPaths = [];
      for ( var j2 = 0; j2 < refs.length; ++j2 ) refPaths.push( paths[refs[j2]] );
      var n = Math.min( nth, refs.length ), pool = null;
      try
      {
         if ( n > 1 )
            pool = detectionPool( refPaths, data, n, function()
            {
               if ( opt.onProgress ) opt.onProgress();
               return !!( opt.abort && opt.abort() );
            }, probeFrame );
         for ( var j3 = 0; j3 < refs.length; ++j3 )
         {
            var r = null;
            if ( opt.abort && opt.abort() )
               return null;
            if ( pool )
               try { r = pool.result( j3 ); } catch ( e ) { r = null; threadFailed( opt, refPaths[j3], "cross check", e ); }
            if ( r === false )
               return null;
            if ( !r )
               try
               {
                  r = probeFrame( { path: refPaths[j3], lines: data.lines } );
               }
               catch ( e2 )
               {
                  opt.log( "** " + baseName( refPaths[j3] ) + " not read for the cross check: " + e2.message );
                  r = null;
               }
            measured.push( r && r.width == W && r.height == H && r.scale > 0 ? r : null );
         }
      }
      finally
      {
         if ( pool ) pool.stop();
      }
      var lowQuartile = function( v )
      {
         // value reached or passed by three quarters of v (the lowest of 4 values)
         v.sort( function( x, y ) { return x - y; } );
         return v.length == 0 ? NaN : v[Math.floor( 0.25 * ( v.length - 1 ) )];
      };
      var drop = {}, dropped = 0;
      var dropLine = function( f, k )
      {
         var tr = found[f].result.probes[k].trails;
         for ( var t = 0; t < tr.length; ++t ) ( drop[f] = drop[f] || {} )[tr[t]] = true;
      };
      for ( var i3 = 0; i3 < faint.length; ++i3 )
      {
         dropLine( faint[i3].frame, faint[i3].probe );
         var ff = found[faint[i3].frame].result;
         ff.crossFaint = ( ff.crossFaint || 0 ) + 1;
      }
      var starDrop = function( f, k )
      {
         dropLine( f, k );
         found[f].result.probes[k].state = "star";
         found[f].result.crossStar = ( found[f].result.crossStar || 0 ) + 1;
      };
      for ( var i4 = 0; i4 < stars.length; ++i4 )
         starDrop( stars[i4].frame, stars[i4].probe );
      var alone = 0;
      for ( var l2 = 0; l2 < lines.length; ++l2 )
      {
         var L = lines[l2], v = [];
         for ( var j4 = 0; j4 < refs.length; ++j4 )
         {
            var mr = measured[j4];
            if ( refs[j4] == L.frame || !mr || !mr.heights[l2] )
               continue;
            v.push( mr.heights[l2].height / mr.scale );
         }
         var fr = found[L.frame].result;
         var pl = fr.probes[L.probe];
         pl.others = v.length;
         if ( v.length < opt.crossMinFrames - 1 )
         {
            pl.state = "alone";
            if ( pl.star )
            {
               starDrop( L.frame, L.probe );            // on a saturated star and not compared: not masked
               ++alone;
            }
            continue;                                   // too few frames with data along the line: kept
         }
         var ratio = lowQuartile( v ) / L.height;
         var limit = pl.geoPass ? opt.geoRatio : opt.crossRatio;
         pl.ratio = ratio;
         pl.state = ratio >= limit ? "sky" : "trail";
         if ( pl.geoPass && pl.state == "sky" && opt.geoStandOut > 0 )
         {
            // a faint trail laid on a structure of the sky (nebula): the other frames show the
            // structure along the line, a good part of the height of the trail, but the line stands
            // out of them on its frame; a part of the sky does not (about as high on every frame)
            var mid = v[Math.floor( 0.5 * ( v.length - 1 ) )];   // v sorted by lowQuartile
            if ( L.height >= opt.geoStandOut * mid )
            {
               pl.state = "trail";
               pl.standOut = true;
            }
         }
         if ( pl.geoPass && pl.state == "trail" )
         {
            // a real line of this frame alone; masked when it shows over most of its length. One that
            // shows on a part only is, as a rule, laid at a slight angle across a trail or runs on from
            // its end: not masked, and reported as unsure (geoVerified)
            if ( evenTrail( pl, opt ) )
               for ( var tk = 0; tk < pl.trails.length; ++tk )
               {
                  var kt = fr.trails[pl.trails[tk]];
                  kt.geoKept = true;
                  if ( kt.grown )
                  {
                     // kept as a satellite trail: masked as far as it was followed past its ends
                     kt.pieces = kt.grown.pieces; kt.uStart = kt.grown.uStart; kt.uEnd = kt.grown.uEnd;
                     kt.length = kt.grown.length; kt.geometry = kt.grown.geometry;
                     fr.geoExtended = ( fr.geoExtended || 0 ) + 1;
                     fr.geoExtendedLength = ( fr.geoExtendedLength || 0 ) + kt.grown.added * opt.binning;
                     kt.grown = null;
                  }
                  // versions from other grids followed further: masked with the trail
                  if ( kt.grownVersions && kt.grownVersions.length > 0 )
                  {
                     kt.versions = ( kt.versions || [] ).concat( kt.grownVersions );
                     fr.geoExtendedVersions = ( fr.geoExtendedVersions || 0 ) + kt.grownVersions.length;
                  }
                  kt.grownVersions = null;
               }
            else
            {
               pl.state = "partial";
               fr.geoPartial = ( fr.geoPartial || 0 ) + 1;
            }
         }
         ( fr.crossRatios = fr.crossRatios || [] ).push( Math.round( 100 * ratio ) / 100 );
         if ( pl.state == "sky" )                       // not a line standing out of the others (geoStandOut)
         {
            dropLine( L.frame, L.probe );
            fr.crossDropped = ( fr.crossDropped || 0 ) + 1;
            ++dropped;
         }
      }
      for ( var key in drop )
      {
         var rs = found[key].result, keep = [], br = 0, brl = 0;
         for ( var t2 = 0; t2 < rs.trails.length; ++t2 )
            if ( !drop[key][t2] )
            {
               keep.push( rs.trails[t2] );
               var vs = rs.trails[t2].versions || [];
               for ( var b = 0; b < vs.length; ++b )
                  if ( vs[b].bridge ) { ++br; brl += vs[b].bridge * opt.binning; }
            }
         rs.trails = keep;
         rs.bridged = br;
         rs.bridgedLength = brl;
      }
      var read = 0;
      for ( var j5 = 0; j5 < measured.length; ++j5 ) if ( measured[j5] ) ++read;
      if ( lines.length > 0 )
         opt.log( ( belt ? "geostationary belt: " : "" ) + lines.length + " line(s) compared with the other frames of the group (" + read + " frames read): " +
                  ( dropped > 0 ? dropped + " found at the same place on the other frames (part of the sky), not masked" :
                                  "none found at the same place on the other frames" ) +
                  " (" + ( ( Date.now() - T0 ) / 1000 ).toFixed( 1 ) + " s)" );
      if ( faint.length > 0 )
         opt.log( ( belt ? "geostationary belt: " : "" ) + faint.length + " line(s) not showing as a thin trail on their frame, not masked" );
      if ( stars.length + alone > 0 )
         opt.log( ( stars.length + alone ) + " line(s) on a saturated star that could not be compared with the other frames, not masked" );
      return { lines: lines.length, dropped: dropped, faint: faint.length, frames: read };
   }

   function processGroup( paths, o )
   {
      // Writes a masked copy of every frame of a registered group that has
      // trails, in opt.copyDir (result.output of each masked frame): every
      // frame is detected first, then the lines kept are compared with the
      // other frames (crossCheck), then the frames are masked.
      // Returns {results, failed, masked, bytes}.
      var opt = options( o ), T0 = Date.now();
      if ( !opt.dryRun && !opt.copyDir )
         throw new Error( "processGroup: no folder for the masked copies" );
      if ( opt.outputDir && !File.directoryExists( opt.outputDir ) )
         File.createDirectory( opt.outputDir, true );
      if ( opt.copyDir && !File.directoryExists( opt.copyDir ) )
         File.createDirectory( opt.copyDir, true );
      opt.log( "masking trails from a scan score of " + opt.minScore + " (frames are listed in the dialog from 20)" +
               ( opt.dryRun ? "; dry run, frames not modified" : "" ) );
      if ( opt.minSpeed > 0 )
         opt.log( "a line with both ends inside the frame is masked only when at least as long as a motion of " +
                  opt.minSpeed + " arcsec/s during the exposure (exposure, focal length and pixel size from the header)" );
      if ( opt.crossCheck )
         opt.log( "a line found at the same place on the other frames of the group is part of the sky: not masked" );
      var nth = threadCount( opt, paths ), pool = null;
      var found = [], results = [], failed = [], coverage = { count: null, frames: 0 }, masked = 0, bytes = 0, unchecked = 0;
      var stopped = false;
      // 0. the fixed sky of the group, removed from each frame before the scan
      opt.sky = groupSky( paths, opt, nth );
      // 1. detection of every frame
      if ( nth > 1 )
      {
         opt.log( "detection on " + Math.min( nth, paths.length ) + " threads" );
         pool = detectionPool( paths, detectData( opt ), nth, function()
         {
            if ( opt.onProgress ) opt.onProgress();
            return !!( opt.abort && opt.abort() );
         } );
      }
      try
      {
         for ( var f = 0; f < paths.length; ++f )
         {
            if ( opt.abort && opt.abort() )
            {
               opt.log( "stopped by the user after " + f + " of " + paths.length + " frames" );
               stopped = true;
               break;
            }
            var fd = null;
            if ( pool )
               try
               {
                  fd = pool.result( f );
               }
               catch ( e )
               {
                  opt.log( "** " + baseName( paths[f] ) + ": detection thread failed (" + e.message +
                           "), detected in the main thread" );
               }
            if ( fd === false )
            {
               opt.log( "stopped by the user after " + f + " of " + paths.length + " frames" );
               stopped = true;
               break;
            }
            if ( !fd )
               try
               {
                  fd = detectHere( paths[f], opt );
               }
               catch ( e2 )
               {
                  failed.push( paths[f] );
                  opt.log( "** " + baseName( paths[f] ) + " not masked: " + e2.message );
                  fd = null;
               }
            found.push( fd );
         }
      }
      finally
      {
         if ( pool ) pool.stop();   // every thread joined, also on a stop or an error
      }
      // 2. the lines of the scan, compared with the other frames; their angles are kept first, for
      // the direction of the belt (trailDirection), which does not depend on that comparison
      for ( var fs = 0; fs < found.length; ++fs )
         if ( found[fs] )
         {
            var rs0 = found[fs].result;
            rs0.scanAngles = rs0.plainAngles || [];
            if ( !rs0.plainAngles )
               for ( var ts = 0; ts < rs0.trails.length; ++ts ) rs0.scanAngles.push( rs0.trails[ts].geometry.angle );
         }
      var compared = opt.crossCheck && !stopped ? crossCheck( paths, found, opt, nth, false ) : null;
      if ( opt.sky )
      {
         var unfitted = 0, onStar = 0;
         for ( var fq = 0; fq < found.length; ++fq )
            if ( found[fq] )
            {
               if ( !found[fq].result.sky ) ++unfitted;
               onStar += found[fq].result.onStar || 0;
            }
         if ( unfitted > 0 )
            opt.log( "** fixed sky not fitted to " + unfitted + " frame(s): scanned as they are" );
         if ( !compared )
         {
            var lost = dropStarLines( found );
            if ( lost > 0 )
               opt.log( lost + " line(s) on a saturated star not compared with the other frames, not masked" );
         }
         else if ( onStar > 0 )
            opt.log( onStar + " line(s) of the scan on a saturated star: masked only when absent from the other frames" );
         opt.sky = null;      // not needed any more
      }
      // 3. near the geostationary belt, a second search along its direction, independent of the
      // scan: it adds the lines that the scan does not mask, compared in turn with the other frames
      var belt = null;
      if ( opt.geoPass && opt.crossCheck && !stopped )
      {
         belt = geoPass( paths, found, opt, nth );
         if ( belt && belt.added > 0 )
            crossCheck( paths, found, opt, nth, true );
      }
      if ( opt.geoPass )
      {
         var verified = geoVerified( found, opt );   // in every case: nothing from the search stays unchecked
         if ( belt )
         {
            opt.log( "geostationary belt: " + verified + " of the " + belt.added + " line(s) found by the search kept " +
                     "(thin trails on their frame, absent from the other frames)" );
            var grown = 0, grownLength = 0;
            for ( var fg = 0; fg < found.length; ++fg )
               if ( found[fg] && found[fg].result.geoExtended > 0 )
               {
                  grown += found[fg].result.geoExtended;
                  grownLength += found[fg].result.geoExtendedLength;
               }
            if ( grown > 0 )
               opt.log( "geostationary belt: " + grown + " of them followed past the ends found by the detector (" +
                        Math.round( grownLength ) + " px more along the trails)" );
         }
         if ( belt && belt.header )
         {
            // direction from the header only: the trails kept along each tell whether the frames confirm it
            var reach = geoOptions( opt ).maxAngle + 1.5, per = [], text = "";
            for ( var b = 0; b < belt.thetas.length; ++b ) per.push( 0 );
            for ( var fb = 0; fb < found.length; ++fb )
            {
               var tb = found[fb] ? found[fb].result.trails : [];
               for ( var ib = 0; ib < tb.length; ++ib )
                  if ( tb[ib].geoPass )
                     for ( var b2 = 0; b2 < belt.thetas.length; ++b2 )
                        if ( angleGap( tb[ib].geometry.angle, belt.thetas[b2] ) <= reach ) { ++per[b2]; break; }
            }
            for ( var b3 = 0; b3 < per.length; ++b3 )
               text += ( b3 > 0 ? ", " : "" ) + per[b3] + " along " + belt.thetas[b3].toFixed( 2 ) + " deg";
            opt.log( ( verified > 0 ? "" : "** " ) + "geostationary belt: direction from the header, line(s) kept: " + text +
                     ( verified > 0 ? "" : ": no trail confirms it on the frames; if the angle in the header is not that " +
                       "of the camera, the geostationary trails beginning or ending inside the frame were not searched" ) );
         }
      }
      // 3. masks and masked copies
      var csv = [ "file,score,candidates,directions,trails,pixels,masked_fraction,seconds" ];
      var tcsv = [ "file,normal_angle_deg,length_px,width_px,peak_sigma" ];
      for ( var f2 = 0; f2 < found.length; ++f2 )
      {
         if ( !found[f2] )
            continue;
         if ( !stopped && opt.abort && opt.abort() )
         {
            opt.log( "stopped by the user after " + f2 + " of " + paths.length + " frames" );
            break;
         }
         try
         {
            var r = processFrame( paths[f2], opt, coverage, found[f2] );
            found[f2] = null;   // the detection is not needed any more
            results.push( r );
            if ( r.pixels > 0 ) ++masked;
            if ( opt.minSpeed > 0 && !r.lengthChecked ) ++unchecked;
            bytes += r.maskBytes;
            if ( opt.onFrame ) opt.onFrame( r );
            csv.push( '"' + baseName( paths[f2] ) + '",' + r.score.toFixed( 1 ) + "," + r.candidates + "," + r.directions + "," +
                      r.trails.length + "," + r.pixels + "," + r.fraction.toFixed( 6 ) + "," + r.seconds.toFixed( 1 ) );
            for ( var t = 0; t < r.trails.length; ++t )
            {
               var tr = r.trails[t];
               tcsv.push( '"' + baseName( paths[f2] ) + '",' + tr.geometry.angle.toFixed( 2 ) + "," +
                          Math.round( 2 * opt.binning * tr.geometry.half ) + "," + opt.binning * tr.width + "," + tr.peak.toFixed( 1 ) );
            }
            if ( r.pixels > 0 || r.candidates > 0 || r.geoAdded > 0 )
               opt.log( ( f2 + 1 ) + "/" + paths.length + " " + baseName( paths[f2] ) + ": " +
                        ( r.pixels > 0 ? r.trails.length + " trail(s), " + share( r.fraction ) + " of the frame masked" :
                                         "no trail confirmed" ) +
                        ( r.extended > 0 ? ", " + r.extended + " followed past their detected ends" : "" ) +
                        ( r.bridged > 0 ? ", " + r.bridged + " gap(s) along a trail masked (" +
                          Math.round( r.bridgedLength ) + " px)" : "" ) +
                        ( r.short > 0 ? ", " + r.short + " short line(s) inside the frame not masked" : "" ) +
                        ( r.geoAdded > 0 ? ", " + r.geoAdded + " line(s) found along the geostationary belt" : "" ) +
                        ( r.crossDropped > 0 ? ", " + r.crossDropped + " line(s) found on the other frames not masked" : "" ) +
                        ( r.crossFaint > 0 ? ", " + r.crossFaint + " line(s) not showing as a thin trail not masked" : "" ) +
                        ( r.crossStar > 0 ? ", " + r.crossStar + " line(s) on a saturated star not compared, not masked" : "" ) +
                        ( r.geoPartial > 0 ? ", ** " + r.geoPartial + " line(s) showing on a part of their length only not " +
                          "masked (unsure)" : "" ) +
                        " (scan score " + r.score.toFixed( 1 ) + ", " + r.seconds.toFixed( 1 ) + " s)" );
         }
         catch ( e3 )
         {
            failed.push( paths[f2] );
            opt.log( "** " + baseName( paths[f2] ) + " not masked: " + e3.message );
         }
      }
      opt.log( masked + " of " + results.length + " frames masked, in " + ( ( Date.now() - T0 ) / 1000 ).toFixed( 1 ) + " s" +
               ( nth > 1 ? " (" + nth + " threads)" : "" ) );
      if ( unchecked > 0 )
         opt.log( "** length of the lines not checked on " + unchecked + " frame(s): exposure, focal length or pixel size " +
                  "missing from the header; add them (FITSHeader process) so that false detections can be rejected" );
      if ( coverage.count )
         bytes += coverageReport( coverage, opt );
      if ( opt.outputDir )
      {
         File.writeTextFile( opt.outputDir + "/frames.csv", csv.join( "\n" ) + "\n" );
         File.writeTextFile( opt.outputDir + "/trails.csv", tcsv.join( "\n" ) + "\n" );
         opt.log( "masks, coverage map and reports: " + megabytes( bytes ) + " in " + opt.outputDir );
      }
      return { results: results, failed: failed, masked: masked, bytes: bytes };
   }

   return {
      VERSION: VERSION,
      DEFAULTS: DEFAULTS,
      processGroup: processGroup,
      processFrame: function( path, o, coverage ) { return processFrame( path, options( o ), coverage ); }
   };
} )();
