<script lang="ts">
import {onMount,tick} from "svelte";
import {SvelteSet} from "svelte/reactivity";
import {getState} from "@/lib/ttt-api";
import {buildTimeline,type TimelineBar,type TimelineGroup,type TimelineLeafRow} from "./timeline-model";

interface VisibleRow
{
    key:string
    title:string
    depth:number
    group:TimelineGroup|null
    leaf:TimelineLeafRow|null
    hasChildren:boolean
    from:number|null
    to:number|null
}

let tasks:TimeEntry[]=$state([]);
let loading:boolean=$state(true);
let loadError:string=$state("");
let now:number=$state(Date.now()/1000);
let expanded:SvelteSet<string>=$state(new SvelteSet());
let timelineScroll:HTMLDivElement|undefined=$state();
let zoomScale:number=$state(1);
let viewportWidth:number=$state(1000);

const groups:TimelineGroup[]=$derived(buildTimeline(tasks,now));
const extent=$derived.by(()=>{
    const starts:number[]=[];
    const ends:number[]=[];
    for (const entry of tasks)
    {
        starts.push(entry.timeStart);
        ends.push(entry.timeEnd<0 || entry.duration<0
            ? Math.max(entry.timeStart,Math.min(now,entry.timeStart+600))
            : Math.max(entry.timeStart,entry.timeEnd));
    }
    if (starts.length===0) return null;
    let min=Math.min(...starts);
    let max=Math.max(...ends);
    if (max-min<3600)
    {
        const center=(min+max)/2;
        min=center-1800;
        max=center+1800;
    }
    return {min,max};
});
const baseChartWidth:number=$derived(extent
    ? Math.max(900,Math.min(2800,(extent.max-extent.min)/3600*70))
    : 900);
const labelColumnWidth:number=$derived(viewportWidth<=650?190:260);
const chartWidth:number=$derived(Math.max(400,viewportWidth-labelColumnWidth,baseChartWidth*zoomScale));
const dayBoundaries:number[]=$derived.by(()=>{
    if (!extent) return [];
    const first=new Date(extent.min*1000);
    first.setHours(6,0,0,0);
    if (first.getTime()/1000>extent.min) first.setDate(first.getDate()-1);
    const boundaries:number[]=[];
    for (const day=new Date(first);day.getTime()/1000<=extent.max;day.setDate(day.getDate()+1))
    {
        const boundary=new Date(day);
        boundary.setHours(6,0,0,0);
        const value=boundary.getTime()/1000;
        if (value>=extent.min && value<=extent.max) boundaries.push(value);
    }
    return boundaries;
});
const visibleRows:VisibleRow[]=$derived.by(()=>{
    const rows:VisibleRow[]=[];
    const visit=(group:TimelineGroup,depth:number):void=>{
        rows.push({key:group.key,title:group.title,depth,group,leaf:null,hasChildren:group.children.length>0,
            from:group.start,to:group.end});
        if (!expanded.has(group.key)) return;
        for (const child of group.children)
        {
            if (child.kind==="group") visit(child,depth+1);
            else rows.push({key:child.key,title:child.title,depth:depth+1,group:null,leaf:child,hasChildren:false,
                from:child.bars.length?Math.min(...child.bars.map(bar=>bar.start)):null,
                to:child.bars.length?Math.max(...child.bars.map(bar=>bar.end)):null});
        }
    };
    for (const group of groups) visit(group,0);
    return rows;
});
const ticks=$derived.by(()=>{
    if (!extent) return [] as number[];
    const span=extent.max-extent.min;
    const options=[300,600,900,1800,3600,7200,14400,21600,43200,86400,172800,604800,1209600,2592000,7776000,31536000];
    const target=span/Math.max(4,chartWidth/150);
    const step=options.find(value=>value>=target)??31536000;
    const first=Math.ceil(extent.min/step)*step;
    const result:number[]=[];
    for (let value=first;value<=extent.max;value+=step) result.push(value);
    return result;
});

const dateFormatter=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const detailFormatter=new Intl.DateTimeFormat(undefined,{year:"numeric",month:"short",day:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit"});

onMount(()=>{
    let alive=true;
    getState().then(state=>{
        if (alive) tasks=state.allTasks;
    }).catch(()=>{
        if (alive) loadError="Could not load task data.";
    }).finally(()=>{
        if (alive) loading=false;
    });
    const timer=window.setInterval(()=>now=Date.now()/1000,1000);
    return ()=>{
        alive=false;
        window.clearInterval(timer);
    };
});

$effect(()=>{
    const element=timelineScroll;
    if (!element) return;
    const resize=():void=>{
        viewportWidth=element.clientWidth;
    };
    const wheel=(event:WheelEvent):void=>{
        if (!event.shiftKey || !extent) return;
        event.preventDefault();
        const rect=element.getBoundingClientRect();
        const labelWidth=element.querySelector<HTMLElement>(".axis-label")?.getBoundingClientRect().width??labelColumnWidth;
        const pointerChartX=event.clientX-rect.left-labelWidth;
        const oldChartX=Math.max(0,Math.min(chartWidth,element.scrollLeft+pointerChartX));
        const anchor=oldChartX/chartWidth;
        const nextScale=Math.max(0.12,Math.min(8,zoomScale*Math.exp(-event.deltaY*0.002)));
        if (nextScale===zoomScale) return;
        zoomScale=nextScale;
        void tick().then(()=>{
            const nextWidth=chartWidth;
            element.scrollTo({left:Math.max(0,anchor*nextWidth-pointerChartX),behavior:"auto"});
        });
    };
    resize();
    window.addEventListener("resize",resize);
    element.addEventListener("wheel",wheel,{passive:false});
    return ()=>{
        window.removeEventListener("resize",resize);
        element.removeEventListener("wheel",wheel);
    };
});

function toggleGroup(key:string):void
{
    if (expanded.has(key)) expanded.delete(key);
    else expanded.add(key);
    expanded=new SvelteSet(expanded);
}

function position(value:number):number
{
    if (!extent) return 0;
    return Math.max(0,Math.min(100,(value-extent.min)/(extent.max-extent.min)*100));
}

function barStyle(bar:TimelineBar):string
{
    const left=position(bar.start);
    const right=position(bar.end);
    const width=Math.max(0.2,right-left);
    return `left:${left}%;width:${width}%;top:${8+bar.lane*18}px`;
}

function barLabel(bar:TimelineBar):string
{
    return `${bar.title || "Untitled task"}: ${detailFormatter.format(new Date(bar.start*1000))} – ${detailFormatter.format(new Date(bar.end*1000))}${bar.running?" (running, shown up to 10 minutes)":""}`;
}

function focusRow(row:VisibleRow):void
{
    if (!extent || row.from===null || row.to===null || !timelineScroll) return;
    const labelWidth=timelineScroll.querySelector<HTMLElement>(".axis-label")?.getBoundingClientRect().width??260;
    const visibleChartWidth=Math.max(0,timelineScroll.clientWidth-labelWidth);
    const center=(position(row.from)+position(row.to))/200*chartWidth;
    timelineScroll.scrollTo({left:Math.max(0,center-visibleChartWidth/2),behavior:"smooth"});
}
</script>

<svelte:head>
    <title>Task Time Tracker: Timeline</title>
</svelte:head>

<header class="page-header">
    <div>
        <h1>Task timeline</h1>
        <p>Task entries arranged by local date and time.</p>
    </div>
</header>

{#if loading}
    <p class="message">Loading tasks…</p>
{:else if loadError}
    <p class="message error">{loadError}</p>
{:else if tasks.length===0}
    <p class="message">No task entries yet. Start tracking a task to see it here.</p>
{:else if extent}
    <main class="timeline-scroll" bind:this={timelineScroll} aria-label="Task timeline">
        <div class="timeline-content" style={`--chart-width:${chartWidth}px`}>
            <div class="axis-row">
                <div class="label-cell axis-label">Groups and tasks</div>
                <div class="chart axis-chart">
                    {#each dayBoundaries as boundary (boundary)}
                        <i class="day-boundary axis-boundary" style={`left:${position(boundary)}%`} title="6:00 AM local day boundary"></i>
                    {/each}
                    {#each ticks as tick (tick)}
                        <div class="tick" style={`left:${position(tick)}%`}>
                            <span>{dateFormatter.format(new Date(tick*1000))}</span>
                        </div>
                    {/each}
                    <span class="range-label start-label">{dateFormatter.format(new Date(extent.min*1000))}</span>
                    <span class="range-label end-label">{dateFormatter.format(new Date(extent.max*1000))}</span>
                </div>
            </div>
            {#each visibleRows as row (row.key)}
                {@const rowHeight=row.leaf?Math.max(34,row.leaf.laneCount*18+8):38}
                <div class={`timeline-row ${row.group?"group-row":"leaf-row"}`} style={`--row-height:${rowHeight}px`}>
                    <div class="label-cell" style={`--indent:${12+row.depth*18}px`}>
                        <div class="row-label-content">
                            {#if row.group}
                                <button class="group-toggle" aria-expanded={expanded.has(row.key)}
                                    aria-label={`${expanded.has(row.key)?"Collapse":"Expand"} ${row.title||"untitled group"}`}
                                    onclick={()=>toggleGroup(row.key)} disabled={!row.hasChildren}>
                                    <span class="chevron" aria-hidden="true">{row.hasChildren?(expanded.has(row.key)?"▾":"▸"):"·"}</span>
                                    <span class="row-title">{row.title||"(untitled group)"}</span>
                                </button>
                            {:else}
                                <span class="leaf-label row-title">{row.title||"(untitled task)"}</span>
                            {/if}
                            <button class="focus-button" onclick={()=>focusRow(row)} disabled={row.from===null}
                                aria-label={`Focus timeline on ${row.title||(row.group?"untitled group":"untitled task")}`}
                                title="Center this row in the timeline">
                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                    <circle cx="12" cy="12" r="5.5"></circle>
                                    <path d="M12 1.75v4M12 18.25v4M1.75 12h4M18.25 12h4"></path>
                                </svg>
                            </button>
                        </div>
                    </div>
                    <div class="chart row-chart">
                        {#each dayBoundaries as boundary (boundary)}
                            <i class="day-boundary" style={`left:${position(boundary)}%`} title="6:00 AM local day boundary"></i>
                        {/each}
                        {#each ticks as tick (tick)}
                            <i class="grid-line" style={`left:${position(tick)}%`}></i>
                        {/each}
                        {#if row.group && row.group.start!==null && row.group.end!==null}
                            {@const groupBar:TimelineBar={id:row.group.key,title:row.group.title,start:row.group.start,end:row.group.end,running:false,lane:0}}
                            <span class="bar group-bar" role="img" style={barStyle(groupBar)} title={barLabel(groupBar)} aria-label={barLabel(groupBar)}></span>
                        {:else if row.leaf}
                            {#each row.leaf.bars as bar (bar.id)}
                                <span class={`bar task-bar ${bar.running?"running":""}`} role="img" style={barStyle(bar)} title={barLabel(bar)} aria-label={barLabel(bar)}></span>
                            {/each}
                        {/if}
                    </div>
                </div>
            {/each}
        </div>
    </main>
{/if}

<a class="back-link" href="/">← Back to tasks</a>

<style lang="sass">
:global(html,body)
    margin: 0
    width: 100%
    height: 100%
    font-family: "figtree", sans-serif

:global(body)
    display: flex
    flex-direction: column
    overflow: hidden
    background: #3a3839
    color: #f1f1f1

:global(a)
    color: #88a2ff

.page-header
    display: flex
    align-items: center
    justify-content: space-between
    gap: 20px
    padding: 18px 24px 14px

    h1
        margin: 0 0 3px
        font-size: 23px
        font-weight: 600

    p
        margin: 0
        color: #c2c2c2
        font-size: 14px

.back-link
    position: absolute
    left: 10px
    bottom: 7px
    z-index: 6
    white-space: nowrap

.message
    margin: auto
    padding: 20px
    color: #d5d5d5
    text-align: center

    &.error
        color: #ffb2a6

.timeline-scroll
    flex: 1
    min-height: 0
    overflow: auto
    padding-bottom: 34px
    border-top: 1px solid #555153

.timeline-content
    width: max-content
    min-width: 100%

.axis-row, .timeline-row
    display: grid
    grid-template-columns: 260px var(--chart-width)

.axis-row
    position: sticky
    top: 0
    z-index: 4
    height: 47px
    background: #302e2f
    border-bottom: 1px solid #777273

.label-cell
    position: sticky
    left: 0
    z-index: 2
    display: flex
    align-items: center
    min-width: 0
    padding: 0 12px 0 var(--indent, 12px)
    overflow: hidden
    background: #3a3839
    border-right: 1px solid #5a5658
    white-space: nowrap
    text-overflow: ellipsis

.row-label-content
    display: flex
    align-items: center
    gap: 5px
    width: 100%
    min-width: 0

.row-title
    min-width: 0
    overflow: hidden
    text-overflow: ellipsis

.axis-label
    z-index: 5
    background: #302e2f
    color: #f5dda9
    font-weight: 600

.chart
    position: relative
    width: var(--chart-width)
    overflow: hidden

.axis-chart
    overflow: visible

.tick
    position: absolute
    top: 0
    bottom: 0
    width: 1px
    border-left: 1px solid #5b5759
    color: #dedbdd
    font-size: 11px

    span
        position: absolute
        left: 5px
        top: 7px
        white-space: nowrap

.range-label
    position: absolute
    top: 27px
    color: #aaa5a7
    font-size: 10px
    white-space: nowrap

.start-label
    left: 5px

.end-label
    right: 5px

.timeline-row
    min-height: var(--row-height)
    border-bottom: 1px solid #504c4e

.group-row
    background: #403d3f

.leaf-row
    background: #383637

.group-toggle
    display: flex
    align-items: center
    gap: 6px
    flex: 1
    min-width: 0
    padding: 0
    border: 0
    color: inherit
    background: transparent
    font: inherit
    text-align: left
    white-space: nowrap
    overflow: hidden
    cursor: pointer

    &:disabled
        cursor: default

.chevron
    width: 14px
    color: #f5dda9
    text-align: center

.focus-button
    flex: 0 0 24px
    display: flex
    align-items: center
    justify-content: center
    width: 24px
    height: 24px
    padding: 3px
    border: 0
    border-radius: 4px
    color: #d4d0d2
    background: transparent
    cursor: pointer

    &:hover:not(:disabled), &:focus-visible
        color: #fff
        background: #5b5658

    &:disabled
        color: #777274
        cursor: default

    svg
        width: 17px
        height: 17px
        fill: none
        stroke: currentColor
        stroke-width: 1.7
        stroke-linecap: round

.leaf-label
    overflow: hidden
    text-overflow: ellipsis

.row-chart
    min-height: var(--row-height)
    background-image: linear-gradient(to right, transparent calc(100% - 1px), #454143 1px)

.grid-line
    position: absolute
    z-index: 0
    top: 0
    bottom: 0
    width: 1px
    background: #514d4f
    opacity: .7

.day-boundary
    position: absolute
    z-index: 1
    top: 0
    bottom: 0
    width: 1px
    border-left: 1px dashed #c56b70
    pointer-events: none

.axis-boundary
    z-index: 2
    border-left-style: solid
    border-left-width: 2px

.bar
    position: absolute
    z-index: 1
    display: block
    height: 13px
    min-width: 2px
    border-radius: 3px
    box-sizing: border-box

.group-bar
    top: 12px !important
    height: 14px
    background: #d6a84d
    opacity: .82

.task-bar
    background: #88a2ff

.running
    background: repeating-linear-gradient(135deg,#a7b8ff 0,#a7b8ff 5px,#586eaf 5px,#586eaf 10px)
    outline: 1px solid #d5ddff

@media (max-width: 650px)
    .page-header
        padding: 14px

    .axis-row, .timeline-row
        grid-template-columns: 190px var(--chart-width)
</style>
