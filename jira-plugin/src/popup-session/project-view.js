import {buildLinkedIssuesPanelView} from 'src/content-linked-issues-helpers';
import {abbreviatePersonName} from 'src/content-people-helpers';
import {buildPullRequestView} from 'src/popup-session/pull-request-view';

// Circular arrow: one iteration of a repeating cycle. Stroke matches --jx-ink-2.
const SPRINT_ICON_URL = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="#5c5c5c" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M13.2 9.3A5.3 5.3 0 1 1 11.9 4"/><path d="M12.6 1.6v2.9H9.7"/></svg>'
)}`;

export function createPopupProjectView(options) {
  const configuration = options?.configuration || {};
  const customFields = configuration.customFields || [];
  const displayFields = configuration.displayFields || {};
  const instanceUrl = configuration.instanceUrl || '';
  const layoutContentBlocks = configuration.layoutContentBlocks || [];
  const loaderGifUrl = configuration.loaderGifUrl || '';
  const showPullRequests = !!configuration.showPullRequests;
  const tooltipLayout = configuration.tooltipLayout || {};
  const attachmentPresentation = options?.attachments;
  const areSameJiraUser = options?.areSameJiraUser || (() => false);
  const buildCustomFieldChips = options?.buildCustomFieldChips;
  const buildEditableFieldChip = options?.buildEditableFieldChip;
  const buildFilterChip = options?.buildFilterChip;
  const buildLabelsChip = options?.buildLabelsChip;
  const buildValueListChip = options?.buildValueListChip;
  const buildLinkHoverTitle = options?.buildLinkHoverTitle;
  const buildTimeTrackingSectionPresentation = options?.buildTimeTrackingSectionPresentation;
  const people = options?.people;
  const buildActiveEditPresentation = options?.buildActiveEditPresentation;
  const encodeJqlValue = options?.encodeJqlValue;
  const fieldEditing = options?.fieldEditing;
  const comments = options?.comments;
  const issueDataModule = options?.issueData;
  const history = options?.history;
  const normalizeRichHtml = options?.normalizeRichHtml;
  const readSprintsFromIssue = options?.readSprintsFromIssue;
  const scopeJqlToProject = options?.scopeJqlToProject;

  function normalizeCommentSortOrder(value) {
    return value === 'newest' ? 'newest' : 'oldest';
  }

  function emptyWatchersState() {
    return {
      open: false,
      loading: false,
      errorMessage: '',
      watchers: [],
      searchResults: [],
      pendingAddIds: [],
      pendingRemoveIds: [],
    };
  }

  function normalizeSecondaryStatusChip(chip) {
    if (!chip) {
      return chip;
    }
    // Chips are one line and ellipsize long values, so every chip carries its full text somewhere.
    return {
      ...chip,
      renderLinkTitle: chip.linkTitle || chip.chipTitle || chip.text || '',
      renderContentTitle: chip.chipTitle || chip.linkTitle || chip.text || '',
    };
  }

  function buildAttachmentChips(attachments) {
    const totals = {
      image: 0,
      pdf: 0,
      doc: 0,
      other: 0
    };

    (attachments || []).forEach(attachment => {
      const mimeType = (attachment.mimeType || '').toLowerCase();
      if (mimeType.startsWith('image/')) {
        totals.image += 1;
      } else if (mimeType === 'application/pdf') {
        totals.pdf += 1;
      } else if (
        mimeType.includes('word') ||
        mimeType.includes('excel') ||
        mimeType.includes('powerpoint') ||
        mimeType.includes('officedocument') ||
        mimeType.includes('msword') ||
        mimeType.includes('opendocument') ||
        mimeType.includes('rtf') ||
        mimeType.startsWith('text/')
      ) {
        totals.doc += 1;
      } else {
        totals.other += 1;
      }
    });

    const chips = [];
    if (totals.image) chips.push({icon: '🖼️', count: totals.image});
    if (totals.pdf) chips.push({icon: '📕', count: totals.pdf});
    if (totals.doc) chips.push({icon: '📝', count: totals.doc});
    if (totals.other) chips.push({icon: '📎', count: totals.other});
    return chips;
  }

  function buildActivityIndicators() {
    return [{
      iconHtml: '<span class="_JX_history_toggle_icon" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" focusable="false" role="presentation"><circle cx="12" cy="12" r="8.25" fill="none" stroke="currentColor" stroke-width="1.75"></circle><path d="M12 7.75v4.6l3.1 1.9" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"></path></svg></span>',
      label: 'History',
      isHistory: true,
      clickable: true,
      title: 'View change history',
      ariaLabel: 'View change history'
    }];
  }

  async function hasLabelSuggestionSupport() {
    const outcome = await issueDataModule.search({purpose: 'label', query: ''});
    return outcome.kind === 'loaded';
  }

  async function describeField(fieldId) {
    const outcome = await fieldEditing.dispatch({type: 'describeField', fieldId});
    return outcome.field || {allowedValues: [], editable: false, fieldId, operations: [], transitions: []};
  }

  function hasMultipleIssueTypeOptions(allowedIssueTypes, currentIssueType) {
    const currentIsSubtask = currentIssueType?.subtask === true;
    return (Array.isArray(allowedIssueTypes) ? allowedIssueTypes : [])
      .filter(issueType => issueType?.id && issueType?.name)
      .filter(issueType => {
        if (typeof issueType?.subtask !== 'boolean' || typeof currentIssueType?.subtask !== 'boolean') return true;
        return issueType.subtask === currentIsSubtask;
      }).length > 1;
  }

  function formatPullRequestAuthor(pullRequest) {
    return pullRequest?.author?.name || pullRequest?.author?.displayName || pullRequest?.author?.username || pullRequest?.author?.email || '--';
  }

  function formatFixVersionText(versions) {
    return (versions || []).map(version => version.name).filter(Boolean).join(', ');
  }

  function formatEnvironmentDisplayText(environment) {
    const text = String(environment || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) return '--';
    return text.length > 120 ? `${text.slice(0, 117).trimEnd()}...` : text;
  }

  function getVisibleSprintsForDisplay(sprints) {
    const sprintList = Array.isArray(sprints) ? sprints : [];
    const activeSprints = sprintList.filter(sprint => String(sprint?.state || '').toLowerCase() === 'active');
    if (activeSprints.length) return activeSprints;
    return sprintList.every(sprint => String(sprint?.state || '').toLowerCase() === 'closed')
      ? sprintList.slice(-1)
      : sprintList;
  }

  // A single sprint's state is drawn as a dot; several sprints name theirs inline.
  function formatSprintText(sprints) {
    const visible = getVisibleSprintsForDisplay(sprints);
    return visible
      .map(sprint => visible.length > 1 && sprint.state ? `${sprint.name} (${String(sprint.state).toLowerCase()})` : sprint.name)
      .filter(Boolean)
      .join(', ');
  }

  function buildWatchersPanelView(state) {
    const watcherState = state?.watcherView || emptyWatchersState();
    const watchers = Array.isArray(watcherState.watchers) ? watcherState.watchers : [];
    const pendingAddIds = new Set(watcherState.pendingAddIds || []);
    const pendingRemoveIds = new Set(watcherState.pendingRemoveIds || []);
    const watcherIds = new Set(watchers.map(watcher => watcher.id));
    const addFeedback = watcherState.addFeedback;
    const removeFeedback = watcherState.removeFeedback;
    const searchResults = (watcherState.searchResults || [])
      .filter(result => result?.id && !watcherIds.has(result.id))
      .map(result => ({
        ...result,
        isPending: pendingAddIds.has(result.id),
        disabledAttr: pendingAddIds.has(result.id) ? 'disabled' : ''
      }));
    return {
      isOpen: !!watcherState.open,
      isLoading: !!watcherState.loading,
      loadingText: watcherState.loading ? 'Loading watchers...' : '',
      errorMessage: watcherState.errorMessage || '',
      searchValue: watcherState.searchValue || '',
      searchLoading: !!watcherState.searchLoading,
      searchHintText: watcherState.searchValue
        ? ''
        : 'Start typing to find users.',
      watchers: watchers.map(watcher => ({
        ...watcher,
        hasAvatar: !!watcher.avatarUrl,
        pendingRemove: pendingRemoveIds.has(watcher.id),
        pendingAction: pendingRemoveIds.has(watcher.id) ? 'Removing...' : '',
        removeDisabled: pendingRemoveIds.has(watcher.id) ? 'disabled' : ''
      })),
      hasWatchers: watchers.length > 0,
      emptyText: watcherState.loading ? '' : 'No watchers yet.',
      searchResults,
      hasSearchSection: searchResults.length > 0 || !!addFeedback,
      hasSearchResults: searchResults.length > 0,
      searchFeedback: addFeedback,
      hasSearchFeedback: !!addFeedback,
      showSearchEmpty: !!(watcherState.searchValue && !watcherState.searchLoading && searchResults.length === 0 && !addFeedback),
      searchEmptyText: 'No matching users.',
      hasWatcherSectionContent: watchers.length > 0 || !!removeFeedback,
      watcherFeedback: removeFeedback,
      hasWatcherFeedback: !!removeFeedback,
    };
  }

  function buildUserAvatarView(user, titlePrefix, fallbackInitials = '--') {
    const view = people.buildUserView(user);
    return {
      avatarUrl: view.avatarUrl,
      initials: view.displayName ? view.initials : fallbackInitials,
      displayName: view.displayName,
      titleText: `${titlePrefix}: ${view.displayName || 'Unknown'}`
    };
  }

  function buildAssigneeAvatarView(state, issueData, canEditAssignee) {
    const assignee = issueData?.fields?.assignee;
    const displayName = assignee?.displayName || 'Unassigned';
    const baseAvatarView = assignee
      ? buildUserAvatarView(assignee, 'Assignee', '--')
      : {
          avatarUrl: '',
          initials: '--',
          displayName,
          titleText: 'Assignee: Unassigned'
        };
    const activeEdit = buildActiveEditPresentation('assignee', state);
    return {
      ...baseAvatarView,
      displayName,
      placeholderText: assignee ? '' : 'Unassigned',
      isEditable: !!canEditAssignee,
      editTitle: activeEdit ? 'Discard' : (assignee ? 'Edit assignee' : 'Assign issue'),
      ...(activeEdit || {})
    };
  }

  function buildTitleView(state, issueData, canEditTitle) {
    const issueKey = String(issueData?.key || '');
    const summary = String(issueData?.fields?.summary || '');
    const issueUrl = `${instanceUrl}browse/${issueKey}`;
    const activeEdit = buildActiveEditPresentation('summary', state);
    return {
      ticketKey: issueKey,
      ticketTitle: summary,
      keyPrefix: `[${issueKey}]`,
      url: issueUrl,
      urlTitle: `[${issueKey}] ${summary}`,
      urlHoverTitle: buildLinkHoverTitle('Open issue in Jira', `[${issueKey}] ${summary}`, issueUrl),
      isEditable: !!canEditTitle,
      editTitle: activeEdit ? 'Discard title changes' : 'Edit issue title',
      ...(activeEdit || {})
    };
  }

  function compareNaturalText(left, right) {
    return String(left || '').localeCompare(String(right || ''), undefined, {
      numeric: true,
      sensitivity: 'base'
    });
  }

  function buildRelatedUserCellView(user, titlePrefix, emptyLabel = '--') {
    if (user) {
      const view = buildUserAvatarView(user, titlePrefix, '--');
      const displayName = view.displayName || emptyLabel;
      return {
        avatarUrl: view.avatarUrl,
        initials: view.initials || '--',
        displayName,
        titleText: `${titlePrefix}: ${displayName}`
      };
    }
    return {
      avatarUrl: '',
      initials: '--',
      displayName: emptyLabel,
      titleText: `${titlePrefix}: ${emptyLabel}`
    };
  }

  // The PR grid gives its width to titles; the cell title keeps the full name.
  function abbreviateUserCellView(view) {
    return {...view, shortName: abbreviatePersonName(view.displayName)};
  }

  // A chip whose label became an icon still names its field in the tooltip:
  // the value line comes first, then what the link does.
  function withValueTitle(chip, valueLine) {
    return {...chip, chipTitle: valueLine, linkTitle: chip.linkTitle ? `${valueLine}\n${chip.linkTitle}` : ''};
  }

  // Jira's own type and priority icons identify the value; the name moves to the tooltip.
  function iconOnlyChip(chip, valueLine) {
    return chip.iconUrl ? {...withValueTitle(chip, valueLine), chipIconOnly: true} : chip;
  }

  function normalizeChildrenSortState(sort) {
    return {
      column: ['type', 'key', 'status', 'assignee'].includes(sort?.column)
        ? sort.column
        : 'key',
      direction: sort?.direction === 'desc'
        ? 'desc'
        : 'asc'
    };
  }

  function normalizePullRequestsSortState(sort) {
    return {
      column: ['id', 'author', 'branch', 'status', 'updated'].includes(sort?.column)
        ? sort.column
        : 'updated',
      direction: sort?.direction === 'asc' ? 'asc' : 'desc'
    };
  }

  function buildRelatedTableSortHeader(sort, column, label, sortLabel = label) {
    const isActive = sort.column === column;
    const isAscendingActive = isActive && sort.direction === 'asc';
    const isDescendingActive = isActive && sort.direction === 'desc';
    const nextDirection = isActive && sort.direction === 'asc' ? 'desc' : 'asc';
    return {
      column,
      label,
      ariaSort: isActive
        ? (sort.direction === 'asc' ? 'ascending' : 'descending')
        : 'none',
      isActive,
      isAscendingActive,
      isDescendingActive,
      title: `Sort by ${String(sortLabel || label).toLowerCase()} ${nextDirection === 'asc' ? 'ascending' : 'descending'}`
    };
  }

  function compareChildrenRows(left, right, column, direction) {
    let result = 0;
    switch (column) {
      case 'type':
        result = compareNaturalText(left?.issueTypeName, right?.issueTypeName);
        break;
      case 'status':
        result = compareNaturalText(left?.statusText, right?.statusText);
        break;
      case 'assignee':
        result = compareNaturalText(left?.assigneeView?.displayName, right?.assigneeView?.displayName);
        break;
      case 'key':
      default:
        result = compareNaturalText(left?.issueKey, right?.issueKey);
        break;
    }
    if (result !== 0) {
      return direction === 'desc' ? result * -1 : result;
    }
    return compareNaturalText(left?.issueKey, right?.issueKey);
  }

  function comparePullRequestRows(left, right, column, direction) {
    if (column === 'updated') {
      if (left.timeValue === null && right.timeValue !== null) return 1;
      if (right.timeValue === null && left.timeValue !== null) return -1;
    }
    let result = 0;
    switch (column) {
      case 'author':
        result = compareNaturalText(left?.authorView?.displayName, right?.authorView?.displayName);
        break;
      case 'branch':
        result = compareNaturalText(left?.branchText, right?.branchText);
        break;
      case 'status':
        result = compareNaturalText(left?.statusText, right?.statusText);
        break;
      case 'updated':
        result = (left.timeValue || 0) - (right.timeValue || 0);
        break;
      case 'id':
      default:
        result = compareNaturalText(left?.idText, right?.idText);
        break;
    }
    if (result !== 0) {
      return direction === 'desc' ? result * -1 : result;
    }
    return compareNaturalText(left?.title, right?.title);
  }

  async function buildPopupDisplayData(state) {
    const {
      key,
      issueData,
      children,
      childrenJql,
      childrenError,
      childrenSort,
      commentSortOrder,
      pullRequests,
      pullRequestsSort,
      lastActionSuccess,
      quickActionView = {},
      historyOpen,
      historyView = {},
    } = state;
    const descriptionAttachmentLookup = attachmentPresentation.buildHistoryAttachmentLookup(issueData.fields.attachment || []);
    const normalizedDescription = await normalizeRichHtml(issueData.renderedFields.description, {
      attachmentLookup: descriptionAttachmentLookup,
      imageMaxHeight: 180
    });
    const normalizedCommentSortOrder = normalizeCommentSortOrder(commentSortOrder);
    const commentsForDisplay = [...(comments.view()?.comments || [])].sort((left, right) => {
      const comparison = Number(left?.createdTimestamp || 0) - Number(right?.createdTimestamp || 0);
      return normalizedCommentSortOrder === 'newest' ? comparison * -1 : comparison;
    });
    const fixVersions = issueData.fields.fixVersions || [];
    const affectsVersions = issueData.fields.versions || [];
    const sprints = readSprintsFromIssue(issueData);
    const commentsTotal = commentsForDisplay.length;
    const attachments = issueData.fields.attachment || [];
    const attachmentViews = attachmentPresentation.buildSectionAttachments(attachments);
    // Jira's "Delete Own Attachments" covers what you uploaded and "Delete All
    // Attachments" (usually admins) the rest. Until those permissions load, offer
    // delete on your own uploads only, like comments.
    const viewer = state.issueSnapshot?.viewer?.user || null;
    const deletePermissions = state.issueSnapshot?.sections?.attachmentPermissions?.data || null;
    const canDeleteAttachment = attachment => {
      if (deletePermissions?.deleteAll) return true;
      if (deletePermissions && !deletePermissions.deleteOwn) return false;
      return areSameJiraUser(attachment.author, viewer);
    };
    const attachmentDelete = state.attachmentDeleteState || {};
    const withDeleteControls = attachment => {
      const isPendingDelete = attachmentDelete.pendingId === attachment.id;
      return {
        ...attachment,
        canDelete: canDeleteAttachment(attachment),
        deleteConfirmText: isPendingDelete ? 'Deleting…' : 'Delete',
        deleteDisabledAttr: attachmentDelete.pendingId ? 'disabled' : '',
        isConfirmingDelete: attachmentDelete.confirmingId === attachment.id,
        isPendingDelete,
      };
    };
    const labels = issueData.fields.labels || [];
    const linkageOutcome = await fieldEditing.dispatch({type: 'describeLinkage'});
    const linkageData = linkageOutcome.linkage || {mode: '', label: 'Parent', editable: false, fieldId: '', currentLink: null};
    const issueTypeName = issueData.fields.issuetype?.name;
    const statusName = issueData.fields.status?.name;
    const priorityName = issueData.fields.priority?.name;
    const projectKey = key.split('-')[0];
    const [
      issueTypeCapability,
      priorityCapability,
      assigneeCapability,
      statusCapability,
      sprintCapability,
      affectsCapability,
      fixVersionsCapability,
      labelsCapability,
      environmentCapability,
      labelSuggestionSupport,
      summaryCapability,
      descriptionCapability,
      timeTrackingCapability,
      customFieldChips,
    ] = await Promise.all([
      displayFields.issueType ? describeField('issuetype') : Promise.resolve({editable: false, allowedValues: []}),
      displayFields.priority ? describeField('priority') : Promise.resolve({editable: false}),
      displayFields.assignee ? describeField('assignee') : Promise.resolve({editable: false}),
      displayFields.status ? describeField('status') : Promise.resolve({transitions: []}),
      displayFields.sprint ? describeField('sprint') : Promise.resolve({editable: false}),
      displayFields.affects ? describeField('versions') : Promise.resolve({editable: false}),
      displayFields.fixVersions ? describeField('fixVersions') : Promise.resolve({editable: false}),
      displayFields.labels ? describeField('labels') : Promise.resolve({editable: false}),
      displayFields.environment ? describeField('environment') : Promise.resolve({editable: false, operations: []}),
      displayFields.labels ? hasLabelSuggestionSupport() : Promise.resolve(false),
      describeField('summary').catch(() => ({editable: false, operations: []})),
      describeField('description').catch(() => ({editable: false, operations: []})),
      describeField('timetracking').catch(() => ({editable: false})),
      buildCustomFieldChips(issueData, customFields, state)
    ]);
    const transitionOptions = statusCapability.transitions || [];
    const statusEditable = Array.isArray(transitionOptions) && transitionOptions.length > 0;
    const issueTypeEditable = !!issueTypeCapability?.editable && hasMultipleIssueTypeOptions(issueTypeCapability.allowedValues, issueData.fields.issuetype);
    const priorityEditable = !!priorityCapability?.editable;
    const assigneeEditable = !!assigneeCapability?.editable;
    const labelsEditable = !!labelsCapability?.editable && !!labelSuggestionSupport;
    const environmentEditable = !!environmentCapability?.editable && (environmentCapability.operations || []).includes('set');
    const summaryEditable = !!summaryCapability?.editable && (summaryCapability.operations || []).includes('set');
    const descriptionEditable = !!descriptionCapability?.editable && (descriptionCapability.operations || []).includes('set');

    const layoutRow1 = tooltipLayout?.row1 || ['issueType', 'status', 'priority'];
    const layoutRow2 = tooltipLayout?.row2 || ['epicParent', 'sprint', 'affects', 'fixVersions'];
    const layoutRow3 = tooltipLayout?.row3 || ['environment', 'labels'];

    // One version keeps the whole chip as its link; several get a link each.
    const buildVersionsChip = (label, jqlField, versions) => {
      const names = (versions || []).map(version => version?.name).filter(Boolean);
      if (names.length > 1) {
        const unique = names.filter((name, index) => names.indexOf(name) === index);
        return buildValueListChip({
          label,
          items: unique.map(name => ({text: name, jqlClause: `${jqlField} = ${encodeJqlValue(name)}`})),
          projectKey,
          anyClause: `${jqlField} in (${unique.map(encodeJqlValue).join(', ')})`,
          anyAction: 'View issues with any listed version',
          oneAction: 'View issues with this version'
        });
      }
      return buildFilterChip(
        `${label}: ${names[0] || '--'}`,
        names[0] ? scopeJqlToProject(projectKey, `${jqlField} = ${encodeJqlValue(names[0])}`) : '',
        {linkLabel: names[0] || ''}
      );
    };
    const visibleSprints = getVisibleSprintsForDisplay(sprints);
    const sprintClauses = visibleSprints
      .map(sprint => sprint?.id
        ? `sprint = ${sprint.id}`
        : (sprint?.name ? `sprint = ${encodeJqlValue(sprint.name)}` : ''))
      .filter(Boolean);
    const sprintJql = sprintClauses.length
      ? scopeJqlToProject(
          projectKey,
          sprintClauses.length === 1 ? sprintClauses[0] : `(${sprintClauses.join(' OR ')})`
        )
      : '';

    const buildRow1Chip = (fieldKey) => {
      switch (fieldKey) {
        case 'issueType':
          return buildEditableFieldChip('issuetype', iconOnlyChip(buildFilterChip(
            issueTypeName || 'No type',
            issueTypeName ? `${scopeJqlToProject(projectKey, `issuetype = ${encodeJqlValue(issueTypeName)}`)}` : '',
            {iconUrl: issueData.fields.issuetype?.iconUrl || '', linkLabel: issueTypeName}
          ), `Issue type: ${issueTypeName || '--'}`), state, {
            canEdit: issueTypeEditable,
            editTitle: 'Edit issue type'
          });
        case 'status':
          return buildEditableFieldChip('status', buildFilterChip(
            statusName || 'No status',
            statusName ? `${scopeJqlToProject(projectKey, `status = ${encodeJqlValue(statusName)}`)}` : '',
            {iconUrl: issueData.fields.status?.iconUrl || '', linkLabel: statusName}
          ), state, {
            canEdit: statusEditable,
            editTitle: 'Change status'
          });
        case 'priority':
          return buildEditableFieldChip('priority', iconOnlyChip(buildFilterChip(
            `Priority: ${priorityName || '--'}`,
            priorityName ? `${scopeJqlToProject(projectKey, `priority = ${encodeJqlValue(priorityName)}`)}` : '',
            {iconUrl: issueData.fields.priority?.iconUrl || '', linkLabel: priorityName}
          ), `Priority: ${priorityName || '--'}`), state, {
            canEdit: priorityEditable,
            editTitle: 'Edit priority'
          });
        case 'epicParent':
          return buildEditableFieldChip('parentLink', {
            text: linkageData?.currentLink
              ? `${linkageData.label}: [${linkageData.currentLink.key}] ${linkageData.currentLink.summary}`
              : `${linkageData?.label || 'Parent'}: --`,
            linkUrl: linkageData?.currentLink?.url || '',
            linkTitle: linkageData?.currentLink
              ? buildLinkHoverTitle(
                  linkageData.mode === 'epicLink' ? 'View epic issue' : 'View parent issue',
                  `[${linkageData.currentLink.key}] ${linkageData.currentLink.summary}`
                )
              : ''
          }, state, {
            canEdit: !!linkageData?.editable,
            editTitle: linkageData?.mode === 'epicLink' ? 'Edit epic link' : 'Edit parent'
          });
        default:
          return null;
      }
    };

    const buildRow2Chip = (fieldKey) => {
      switch (fieldKey) {
        case 'sprint': {
          // The icon stands in for the "Sprint:" label and a dot for "(ACTIVE)".
          const sprintText = formatSprintText(sprints);
          const sprintState = visibleSprints.length === 1 ? String(visibleSprints[0]?.state || '').toLowerCase() : '';
          // Several sprints link one each; the icon links to all of them.
          const chip = visibleSprints.length > 1 ? buildValueListChip({
            label: 'Sprint',
            headerIconUrl: SPRINT_ICON_URL,
            items: visibleSprints.map(sprint => ({
              text: sprint.state ? `${sprint.name} (${String(sprint.state).toLowerCase()})` : sprint.name,
              jqlClause: sprint?.id ? `sprint = ${sprint.id}` : (sprint?.name ? `sprint = ${encodeJqlValue(sprint.name)}` : '')
            })),
            projectKey,
            anyClause: `(${sprintClauses.join(' OR ')})`,
            anyAction: 'View issues in any listed sprint',
            oneAction: 'View issues in this sprint'
          }) : withValueTitle(buildFilterChip(
            sprintText || '--',
            sprintJql,
            {
              chipState: sprintState ? {stateKey: sprintState, stateLabel: `${sprintState[0].toUpperCase()}${sprintState.slice(1)} sprint`} : null,
              iconUrl: SPRINT_ICON_URL,
              linkLabel: visibleSprints.length > 1 ? 'listed sprints' : (sprintText || ''),
            }
          ), `Sprint: ${sprintText || '--'}${sprintState ? ` (${sprintState})` : ''}`);
          return buildEditableFieldChip('sprint', chip, state, {
            canEdit: !!sprintCapability?.editable,
            editTitle: 'Edit sprint'
          });
        }
        case 'affects':
          return buildEditableFieldChip('versions', buildVersionsChip('Affects', 'affectedVersion', affectsVersions), state, {
            canEdit: !!affectsCapability?.editable,
            isRightAligned: true
          });
        case 'fixVersions':
          return buildEditableFieldChip('fixVersions', buildVersionsChip('Fix version', 'fixVersion', fixVersions), state, {
            canEdit: !!fixVersionsCapability?.editable,
            isRightAligned: true
          });
        default:
          return null;
      }
    };

    const environmentText = formatEnvironmentDisplayText(issueData.fields.environment);
    const environmentTooltip = String(issueData.fields.environment || '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .trim();

    const buildRow3Chip = (fieldKey) => {
      switch (fieldKey) {
        case 'environment':
          return buildEditableFieldChip('environment', buildFilterChip(
            `Environment: ${environmentText}`,
            '',
            {
              chipTitle: environmentTooltip ? `Environment: ${environmentTooltip}` : 'Environment: --',
              truncateText: true
            }
          ), state, {
            canEdit: environmentEditable,
            editTitle: 'Edit environment'
          });
        case 'labels':
          return buildEditableFieldChip('labels', buildLabelsChip(labels, projectKey), state, {
            canEdit: labelsEditable,
            editTitle: 'Edit labels'
          });
        default:
          return null;
      }
    };

    // Chip text arrives as "Label: value". Split it so the template can set the
    // label quietly and the value in full ink. Both keys are always present:
    // Mustache would otherwise resolve a missing one from the enclosing context.
    const withChipTextParts = chip => {
      if (!chip) return chip;
      const text = String(chip.text ?? '');
      const match = text.match(/^([^:[\]]{1,40}:)\s([\s\S]*)$/);
      return {...chip, textLabel: match ? match[1] : '', textValue: match ? match[2] : text};
    };
    // The layout editor lets any field sit in any row and stores custom fields as
    // "custom_<fieldId>" at their position, so chips follow the layout's order.
    // A custom field missing from the layout keeps its configured row, at the end.
    const buildLayoutChip = fieldKey => buildRow1Chip(fieldKey) || buildRow2Chip(fieldKey) || buildRow3Chip(fieldKey);
    const layoutKeys = new Set([...layoutRow1, ...layoutRow2, ...layoutRow3]);
    const customChipsById = new Map();
    [1, 2, 3].forEach(row => (customFieldChips[row] || []).forEach(chip => {
      customChipsById.set(chip.customFieldId, [...(customChipsById.get(chip.customFieldId) || []), chip]);
    }));
    const buildRowChips = (layoutRow, row) => layoutRow
      .flatMap(key => String(key).startsWith('custom_')
        ? customChipsById.get(String(key).slice('custom_'.length)) || []
        : [buildLayoutChip(key)])
      .filter(Boolean)
      .concat((customFieldChips[row] || []).filter(chip => !layoutKeys.has(`custom_${chip.customFieldId}`)));
    const row1Chips = buildRowChips(layoutRow1, 1).map(normalizeSecondaryStatusChip).filter(Boolean).map(withChipTextParts);
    const row2Chips = buildRowChips(layoutRow2, 2);
    const row3Chips = buildRowChips(layoutRow3, 3);
    const secondaryStatusRows = [
      {
        rowClass: '',
        chips: row2Chips.map(normalizeSecondaryStatusChip).filter(Boolean).map(withChipTextParts),
      },
      {
        rowClass: '_JX_status_row_lower',
        chips: row3Chips.map(normalizeSecondaryStatusChip).filter(Boolean).map(withChipTextParts),
      }
    ].filter(row => row.chips.length > 0);
    const maxMetaFieldsPerRow = Math.max(row2Chips.length, row3Chips.length);

    const issueUrl = instanceUrl + 'browse/' + key;
    const showDescription = displayFields.description !== false;
    const showAttachments = layoutContentBlocks.includes('attachments');
    const showChildren = layoutContentBlocks.includes('children');
    const showComments = layoutContentBlocks.includes('comments');
    const showTimeTracking = layoutContentBlocks.includes('timeTracking');
    const visibleCommentsTotal = showComments ? commentsTotal : 0;
    const visibleAttachmentImages = showAttachments ? attachmentViews.images.map(withDeleteControls) : [];
    const visibleAttachmentFiles = showAttachments ? attachmentViews.files.map(withDeleteControls) : [];
    const visibleAttachmentsTotal = visibleAttachmentImages.length + visibleAttachmentFiles.length;
    const normalizedChildrenSort = normalizeChildrenSortState(childrenSort);
    const normalizedPullRequestsSort = normalizePullRequestsSortState(pullRequestsSort);
    const childIssues = Array.isArray(children) ? children.filter(Boolean) : [];
    const childRows = childIssues
      .map(child => {
        const issueKey = String(child?.key || '').trim();
        const summary = String(child?.fields?.summary || issueKey || '');
        const url = issueKey ? `${instanceUrl}browse/${issueKey}` : '';
        return {
          id: child?.id || issueKey,
          issueKey,
          summary,
          issueUrl: url,
          issueLinkTitle: issueKey
            ? buildLinkHoverTitle('Open issue in Jira', `[${issueKey}] ${summary}`, url)
            : '',
          issueTypeIconUrl: child?.fields?.issuetype?.iconUrl || '',
          issueTypeName: child?.fields?.issuetype?.name || '--',
          issueTypeTitle: `Issue type: ${child?.fields?.issuetype?.name || '--'}`,
          statusText: child?.fields?.status?.name || '--',
          assigneeView: buildRelatedUserCellView(child?.fields?.assignee, 'Assignee', 'Unassigned')
        };
      })
      .filter(row => row.issueKey)
      .sort((left, right) => compareChildrenRows(left, right, normalizedChildrenSort.column, normalizedChildrenSort.direction));
    const childSectionError = String(childrenError || '').trim();
    const normalizedChildrenJql = String(childrenJql || '').trim();
    const childrenJqlUrl = normalizedChildrenJql
      ? `${instanceUrl}issues/?jql=${encodeURIComponent(normalizedChildrenJql)}`
      : '';
    const childrenSortHeaders = [
      buildRelatedTableSortHeader(normalizedChildrenSort, 'type', 'Type'),
      buildRelatedTableSortHeader(normalizedChildrenSort, 'key', 'Key / Summary', 'key'),
      buildRelatedTableSortHeader(normalizedChildrenSort, 'status', 'Status'),
      buildRelatedTableSortHeader(normalizedChildrenSort, 'assignee', 'Assignee')
    ];
    const prSortHeaders = [
      buildRelatedTableSortHeader(normalizedPullRequestsSort, 'id', 'Title', 'PR ID'),
      buildRelatedTableSortHeader(normalizedPullRequestsSort, 'author', 'Author'),
      buildRelatedTableSortHeader(normalizedPullRequestsSort, 'branch', 'Branch', 'source branch'),
      buildRelatedTableSortHeader(normalizedPullRequestsSort, 'status', 'Status'),
      {label: 'Signals', isStatic: true},
      {...buildRelatedTableSortHeader(normalizedPullRequestsSort, 'updated', 'Updated'),
        title: `Sort by last update ${normalizedPullRequestsSort.column === 'updated' && normalizedPullRequestsSort.direction === 'desc' ? 'oldest first' : 'newest first'}. Open: latest commit; merged: merge time; closed: close time. Uses updated/created time when unavailable.`},
    ];
    const reporterView = displayFields.reporter && issueData.fields.reporter
      ? buildUserAvatarView(issueData.fields.reporter, 'Reporter', '--')
      : null;
    const assigneeView = displayFields.assignee
      ? buildAssigneeAvatarView(state, issueData, assigneeEditable)
      : null;
    const titleView = buildTitleView(state, issueData, summaryEditable);
    const titleStatusText = titleView.isEditing && titleView.fieldKey === 'summary' ? titleView.loadingText : '';
    const watches = issueData.fields.watches || {};
    const watcherCount = Number.isFinite(Number(watches.watchCount)) ? Number(watches.watchCount) : 0;
    const watchersPanel = buildWatchersPanelView(state);
    const linkedIssuesPanel = buildLinkedIssuesPanelView(state, issueData, {
      buildLinkHoverTitle,
      buildUserView: people.buildUserView,
      children: childIssues,
      childrenJql: normalizedChildrenJql,
      instanceUrl,
      remoteLinks: state.issueSnapshot?.sections?.remoteLinks?.items || [],
    });
    const timeTrackingSection = showTimeTracking ? buildTimeTrackingSectionPresentation(issueData, state.timeTrackingEditState, timeTrackingCapability) : null;
    const rawDescription = typeof issueData?.fields?.description === 'string' ? issueData.fields.description : '';
    const descriptionState = state.descriptionEditState || null;
    const descriptionHasChanges = String(descriptionState?.inputValue || '') !== String(descriptionState?.originalInputValue || '');
    const descriptionUploads = Array.isArray(descriptionState?.uploads) ? descriptionState.uploads : [];
    const descriptionHasUploadsInFlight = descriptionUploads.some(item => item?.status === 'uploading');
    const descriptionSection = showDescription ? {
      bodyHtml: normalizedDescription || '',
      canEdit: descriptionEditable,
      cancelDisabledAttr: descriptionState?.saving ? 'disabled' : '',
      draftValue: String(descriptionState?.inputValue ?? rawDescription ?? ''),
      editButtonLabel: normalizedDescription ? '' : 'Edit',
      editButtonTitle: normalizedDescription ? 'Edit description' : 'Add description',
      emptyText: 'No description yet.',
      hasContent: !!normalizedDescription,
      hasStatusMessage: !!descriptionState?.statusMessage,
      hasUploads: descriptionUploads.length > 0,
      inputPlaceholder: 'Add a description',
      isEditing: !!descriptionState?.open,
      saveDisabledAttr: (!descriptionHasChanges || !!descriptionState?.saving || descriptionHasUploadsInFlight) ? 'disabled' : '',
      saveText: descriptionState?.saving ? 'Saving...' : (descriptionHasUploadsInFlight ? 'Uploading...' : 'Save'),
      showEditButton: descriptionEditable && !descriptionState?.open,
      showEmptyEditButton: descriptionEditable && !descriptionState?.open && !normalizedDescription,
      statusClass: descriptionState?.statusKind === 'error'
        ? '_JX_description_status_error'
        : (descriptionState?.statusKind === 'success' ? '_JX_description_status_success' : '_JX_description_status_info'),
      statusMessage: descriptionState?.statusMessage || '',
      toolbarButtons: [
        {action: 'bold', label: 'B', title: 'Bold'},
        {action: 'italic', label: 'I', title: 'Italic'},
        {action: 'underline', label: 'U', title: 'Underline'},
        {action: 'bulletList', label: '• List', title: 'Bullet list'},
        {action: 'numberList', label: '1. List', title: 'Numbered list'},
        {action: 'codeBlock', label: '{ }', title: 'Code block'},
      ],
      uploads: descriptionUploads.map(item => ({
        fileName: item.fileName,
        previewUrl: item.previewUrl || item.displayUrl || '',
        stateClass: item.status === 'error' ? ' is-error' : '',
        statusText: item.status === 'uploading'
          ? 'Uploading to Jira...'
          : (item.status === 'uploaded' ? 'Attached to issue' : (item.errorMessage || 'Upload failed')),
      })),
    } : null;
    const displayData = {
      urlTitle: titleView.urlTitle,
      ticketKey: titleView.ticketKey,
      ticketTitle: titleView.ticketTitle,
      url: titleView.url,
      urlHoverTitle: titleView.urlHoverTitle,
      copyUrl: issueUrl,
      copyTicket: key,
      copyTitle: issueData.fields.summary,
      childrenJqlUrl,
      childrenJqlTitle: normalizedChildrenJql
        ? `View all child issues in Jira (${normalizedChildrenJql})`
        : '',
      childrenRows: [],
      childrenSortHeaders,
      childrenErrorText: childSectionError,
      hasChildrenError: !!childSectionError,
      hasChildrenRows: childRows.length > 0,
      showChildrenSection: showChildren && (childRows.length > 0 || !!childSectionError),
      prs: [],
      prSortHeaders,
      description: showDescription ? normalizedDescription : '',
      descriptionSection,
      hasBodyContent: true,
      emptyBodyText: (!normalizedDescription && visibleAttachmentsTotal === 0 && visibleCommentsTotal === 0)
        ? 'No description, attachments or comments.'
        : '',
      attachments,
      fileAttachments: visibleAttachmentFiles,
      previewAttachments: visibleAttachmentImages,
      showAttachmentsSection: visibleAttachmentsTotal > 0,
      commentSortToggleAriaPressed: normalizedCommentSortOrder === 'newest' ? 'true' : 'false',
      commentSortToggleLabel: normalizedCommentSortOrder === 'newest' ? 'Newest first' : 'Oldest first',
      commentSortToggleIsNewest: normalizedCommentSortOrder === 'newest',
      commentSortToggleIsOldest: normalizedCommentSortOrder !== 'newest',
      commentSortToggleTitle: normalizedCommentSortOrder === 'newest'
        ? 'Switch to oldest comments first'
        : 'Switch to newest comments first',
      commentsForDisplay: showComments ? commentsForDisplay : [],
      showCommentsSection: showComments || commentsForDisplay.length > 0,
      showCommentComposer: showComments,
      issuetype: issueData.fields.issuetype,
      status: issueData.fields.status,
      priority: issueData.fields.priority,
      issueTypeText: displayFields.issueType ? (issueTypeName || 'No type') : '',
      statusText: displayFields.status ? (statusName || 'No status') : '',
      sprintText: displayFields.sprint ? (formatSprintText(sprints) || 'No sprint') : '',
      fixVersionText: displayFields.fixVersions ? (formatFixVersionText(fixVersions) || 'No fix version') : '',
      useWideAnnotation: maxMetaFieldsPerRow > 3,
      row1Chips,
      row2Chips,
      row3Chips,
      secondaryStatusRows,
      timeTrackingSection,
      hasComments: visibleCommentsTotal > 0,
      commentsTotal: visibleCommentsTotal,
      attachmentChips: displayFields.attachments ? buildAttachmentChips(attachments) : [],
      reporter: displayFields.reporter ? issueData.fields.reporter : null,
      reporterView,
      assignee: displayFields.assignee ? issueData.fields.assignee : null,
      assigneeView,
      titleView,
      watchersTrigger: {
        count: watcherCount,
        title: watcherCount === 1 ? '1 watcher' : `${watcherCount} watchers`,
        watchingTitle: watches.isWatching ? 'You are watching this issue.' : 'You are not watching this issue.',
        isWatching: !!watches.isWatching,
        isOpen: watchersPanel.isOpen,
        isLoading: watchersPanel.isLoading,
        hasCount: true,
      },
      watchersPanel,
      linkedIssuesTrigger: {
        count: linkedIssuesPanel.count,
        title: `Children and links: ${linkedIssuesPanel.count}`,
        isOpen: linkedIssuesPanel.isOpen,
      },
      linkedIssuesPanel,
      commentUrl: issueUrl,
      hasFieldSummary: row1Chips.length > 0 || row2Chips.length > 0 || row3Chips.length > 0,
      activityIndicators: [],
      loaderGifUrl,
      actionNoticeText: titleStatusText || quickActionView.errorMessage || quickActionView.notice || lastActionSuccess,
      actionNoticeKind: titleStatusText ? 'info' : (quickActionView.errorMessage ? 'error' : 'success'),
    };
    if (issueData.fields.comment?.comments?.[0]?.id) {
      displayData.commentUrl = `${displayData.url}#comment-${issueData.fields.comment.comments[0].id}`;
    }
    if (displayData.showChildrenSection) {
      displayData.childrenRows = childRows;
    }
    if (showPullRequests && Array.isArray(pullRequests) && pullRequests.length) {
      const filteredPullRequests = pullRequests.filter(pr => pr && pr.url !== location.href);
      displayData.prs = filteredPullRequests
        .map((pr, index) => ({
          id: pr.id,
          url: pr.url,
          authorView: abbreviateUserCellView(buildRelatedUserCellView(pr?.author, 'Author', formatPullRequestAuthor(pr))),
          ...buildPullRequestView(pr, index),
        }))
        .sort((left, right) => comparePullRequestRows(left, right, normalizedPullRequestsSort.column, normalizedPullRequestsSort.direction));
      const hosts = new Set();
      displayData.gitlabConnections = displayData.prs.flatMap(pr => {
        if (!pr.connection) return [];
        const origin = new URL(pr.connection.url).origin;
        if (hosts.has(origin)) return [];
        hosts.add(origin);
        return [pr.connection];
      });
    }
    displayData.activityIndicators = buildActivityIndicators();
    displayData.hasRow1Meta = !!displayData.watchersTrigger || !!displayData.linkedIssuesTrigger || displayData.activityIndicators.length > 0;
    displayData.hasPrimaryStatusRow = row1Chips.length > 0 || displayData.hasRow1Meta;
    displayData.historyOpen = !!historyOpen;
    displayData.changelogLoading = !!historyView.loading;
    displayData.changelogEntries = historyOpen ? await history.formatChangelogForDisplay(historyView.data, issueData) : [];
    displayData.hasChangelogEntries = historyOpen && displayData.changelogEntries.length > 0;
    displayData.showChangelogEmpty = historyOpen && !historyView.loading && displayData.changelogEntries.length === 0;
    return displayData;
  }

  return {
    buildPopupDisplayData,
  };
}
